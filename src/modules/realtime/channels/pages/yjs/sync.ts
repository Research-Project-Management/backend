import { Injectable, Logger } from '@nestjs/common';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {
  RealtimeException,
  RealtimeValidationFailedException,
} from '../../../core/errors';
import {
  PAGES_REALTIME_DEFAULTS,
  PagesRealtimeConfigService,
} from '../config';
import type { SyncMessageResult } from '../types';
import type { YjsSizeTrackedSession } from './util';

const FULL_ENCODE_HIGH_WATERMARK_RATIO = 0.75;

function computeApproxSharedChars(doc: Y.Doc): number {
  let approxChars = 0;
  for (const item of doc.share.values()) {
    if (
      item instanceof Y.Text ||
      item instanceof Y.Array ||
      ('length' in item && typeof item.length === 'number')
    ) {
      approxChars += Number(item.length);
    }
  }
  return approxChars;
}

@Injectable()
export class YjsUpdateValidator {
  private readonly logger = new Logger(YjsUpdateValidator.name);

  public validateSyncPayload(
    data: unknown,
    maxSizeBytes: number = PAGES_REALTIME_DEFAULTS.yjs.maxUpdateSizeBytes,
  ): Uint8Array {
    if (!data) {
      throw new RealtimeValidationFailedException(
        'Missing binary payload for Yjs synchronization',
      );
    }

    let bytes: Uint8Array;
    if (data instanceof Uint8Array) {
      bytes = data;
    } else if (Buffer.isBuffer(data)) {
      bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    } else {
      throw new RealtimeValidationFailedException(
        'Binary payload required for Yjs sync (disallowed text/array encoding)',
      );
    }

    if (bytes.byteLength > maxSizeBytes) {
      throw new RealtimeValidationFailedException(
        `Sync payload exceeds maximum size limit of ${maxSizeBytes} bytes (received ${bytes.byteLength} bytes)`,
      );
    }

    try {
      const decoder = decoding.createDecoder(bytes);
      if (bytes.byteLength > 0) {
        decoding.hasContent(decoder);
      }
    } catch (err: unknown) {
      this.logger.warn(
        `Malformed Yjs sync frame rejected: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new RealtimeValidationFailedException(
        'Malformed sync protocol frame',
      );
    }

    return bytes;
  }

  public validatePreApplySize(
    doc: Y.Doc,
    incomingUpdateBytes: number,
    maxDocumentSizeBytes: number = PAGES_REALTIME_DEFAULTS.yjs
      .maxDocumentSizeBytes,
  ): void {
    const approxChars = computeApproxSharedChars(doc);
    if (approxChars * 3 + incomingUpdateBytes > maxDocumentSizeBytes) {
      throw new RealtimeValidationFailedException(
        `Update rejected: would exceed document size limit of ${maxDocumentSizeBytes} bytes`,
      );
    }
  }

  public validatePostApplySize(
    doc: Y.Doc,
    maxDocumentSizeBytes: number = PAGES_REALTIME_DEFAULTS.yjs
      .maxDocumentSizeBytes,
    approxEncodedBytes: number = 0,
    maxTextLengthBytes: number = PAGES_REALTIME_DEFAULTS.yjs.maxTextLengthBytes,
    baselineBinaryBytes?: number,
  ): number | null {
    const yText = doc.getText('latex');
    if (yText.length * 3 > maxTextLengthBytes) {
      const textBytes = Buffer.byteLength(yText.toJSON(), 'utf8');
      if (textBytes > maxTextLengthBytes) {
        throw new RealtimeValidationFailedException(
          `Document text length exceeded limit (${textBytes} > ${maxTextLengthBytes} bytes)`,
        );
      }
    }

    if (maxDocumentSizeBytes > 1024) {
      const baseline =
        baselineBinaryBytes !== undefined
          ? baselineBinaryBytes
          : computeApproxSharedChars(doc) * 3;
      if (
        baseline + approxEncodedBytes <=
        maxDocumentSizeBytes * FULL_ENCODE_HIGH_WATERMARK_RATIO
      ) {
        return null;
      }
    }

    const encoded = Y.encodeStateAsUpdate(doc);
    if (encoded.byteLength > maxDocumentSizeBytes) {
      throw new RealtimeValidationFailedException(
        `Document size limit exceeded after update (${encoded.byteLength} > ${maxDocumentSizeBytes} bytes)`,
      );
    }
    return encoded.byteLength;
  }
}

export class YjsSyncProtocol {
  constructor(
    private readonly validator: YjsUpdateValidator,
    private readonly logger: Logger,
    private readonly config?: PagesRealtimeConfigService,
  ) {}

  private get maxUpdateSizeBytes(): number {
    return (
      this.config?.getYjsConfig?.()?.maxUpdateSizeBytes ??
      PAGES_REALTIME_DEFAULTS.yjs.maxUpdateSizeBytes
    );
  }

  private get maxTextLengthBytes(): number {
    return (
      this.config?.getYjsConfig?.()?.maxTextLengthBytes ??
      PAGES_REALTIME_DEFAULTS.yjs.maxTextLengthBytes
    );
  }

  private get maxDocumentSizeBytes(): number {
    return (
      this.config?.getYjsConfig?.()?.maxDocumentSizeBytes ??
      PAGES_REALTIME_DEFAULTS.yjs.maxDocumentSizeBytes
    );
  }

  public normalizeToUint8Array(data: unknown): Uint8Array {
    return this.validator.validateSyncPayload(data, this.maxUpdateSizeBytes);
  }

  public assertPostApplySizeBeforeMutation(
    session: YjsSizeTrackedSession,
    applyAction: (targetDoc: Y.Doc) => void,
    incomingBytes = 0,
  ): number | null {
    const doc = session.doc;
    const maxDocSize = this.maxDocumentSizeBytes;
    const maxTextLength = this.maxTextLengthBytes;
    const approxChars = computeApproxSharedChars(doc);
    const baseline =
      session.baselineBinaryBytes !== undefined
        ? session.baselineBinaryBytes
        : approxChars * 3;
    const approxCumulative = (session.approxEncodedBytes ?? 0) + incomingBytes;

    if (
      maxDocSize <= 1024 ||
      approxChars * 3 + incomingBytes > maxTextLength ||
      baseline + approxCumulative >
        maxDocSize * FULL_ENCODE_HIGH_WATERMARK_RATIO
    ) {
      const tempDoc = new Y.Doc();
      try {
        tempDoc.getText('latex');
        Y.applyUpdateV2(tempDoc, Y.encodeStateAsUpdateV2(doc));
        applyAction(tempDoc);
        return this.validator.validatePostApplySize(
          tempDoc,
          maxDocSize,
          maxDocSize,
          maxTextLength,
          baseline,
        );
      } finally {
        tempDoc.destroy();
      }
    }
    return null;
  }

  /**
   * GoF Template Method consolidating pre-apply size check, single-pass ephemeral
   * tempDoc validation ONLY above 75% capacity, session mutation, and O(1)
   * baseline + incremental byte tracking without 3x synchronous state encoding.
   */
  public applyValidatedUpdate<TResult>(
    session: YjsSizeTrackedSession,
    incomingBytes: number,
    steps: {
      applyToTempDoc: (tempDoc: Y.Doc) => void;
      applyToSessionDoc: (doc: Y.Doc) => {
        result: TResult;
        appliedBytes: number;
      };
    },
  ): TResult {
    this.validator.validatePreApplySize(
      session.doc,
      incomingBytes,
      this.maxDocumentSizeBytes,
    );
    const preValidatedBytes = this.assertPostApplySizeBeforeMutation(
      session,
      steps.applyToTempDoc,
      incomingBytes,
    );
    const { result, appliedBytes } = steps.applyToSessionDoc(session.doc);

    if (preValidatedBytes !== null) {
      session.baselineBinaryBytes = preValidatedBytes;
      session.approxEncodedBytes = 0;
      return result;
    }

    session.approxEncodedBytes =
      (session.approxEncodedBytes ?? 0) + appliedBytes;
    const postMeasuredBytes = this.validator.validatePostApplySize(
      session.doc,
      this.maxDocumentSizeBytes,
      session.approxEncodedBytes,
      this.maxTextLengthBytes,
      session.baselineBinaryBytes,
    );
    if (postMeasuredBytes !== null) {
      session.baselineBinaryBytes = postMeasuredBytes;
      session.approxEncodedBytes = 0;
    }
    return result;
  }

  public handleSyncMessage(
    session: YjsSizeTrackedSession,
    projectId: string,
    docId: string,
    data: unknown,
    origin: string,
  ): SyncMessageResult {
    const rawBytes = this.normalizeToUint8Array(data);
    if (rawBytes.byteLength === 0) {
      return { reply: null, broadcastUpdate: null };
    }

    try {
      const peekDec = decoding.createDecoder(rawBytes);
      const peekMsgType = decoding.readVarUint(peekDec);
      const isMutationFrame =
        peekMsgType === syncProtocol.messageYjsUpdate ||
        peekMsgType === syncProtocol.messageYjsSyncStep2;

      if (!isMutationFrame) {
        const decoder = decoding.createDecoder(rawBytes);
        const encoder = encoding.createEncoder();
        const msgType = syncProtocol.readSyncMessage(
          decoder,
          encoder,
          session.doc,
          origin,
        );
        const reply =
          encoding.length(encoder) > 0
            ? Buffer.from(encoding.toUint8Array(encoder))
            : null;
        return { reply, broadcastUpdate: null, msgType };
      }

      return this.applyValidatedUpdate(session, rawBytes.byteLength, {
        applyToTempDoc: (tempDoc) => {
          const tempDec = decoding.createDecoder(rawBytes);
          const tempEnc = encoding.createEncoder();
          syncProtocol.readSyncMessage(tempDec, tempEnc, tempDoc, origin);
        },
        applyToSessionDoc: (doc) => {
          const decoder = decoding.createDecoder(rawBytes);
          const encoder = encoding.createEncoder();
          const msgType = syncProtocol.readSyncMessage(
            decoder,
            encoder,
            doc,
            origin,
          );
          const reply =
            encoding.length(encoder) > 0
              ? Buffer.from(encoding.toUint8Array(encoder))
              : null;

          let broadcastUpdate: Buffer | null = null;
          const rawUpdate = this.extractRawUpdateIfPresent(rawBytes, msgType);
          if (rawUpdate) {
            const updateEncoder = encoding.createEncoder();
            syncProtocol.writeUpdate(updateEncoder, rawUpdate);
            broadcastUpdate = Buffer.from(encoding.toUint8Array(updateEncoder));
          }
          return {
            result: { reply, broadcastUpdate, msgType },
            appliedBytes: rawBytes.byteLength,
          };
        },
      });
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(
        `Failed to decode or process sync message for ${projectId}:${docId}: ${err instanceof Error ? err.message : String(err)}`,
      );
      return { reply: null, broadcastUpdate: null };
    }
  }

  public handleSyncStep1(
    session: YjsSizeTrackedSession,
    stateVector: unknown,
  ): Buffer {
    const rawVector = this.normalizeToUint8Array(stateVector);
    try {
      const stateVectorToUse = this.unwrapStep1StateVector(rawVector);
      const encoder = encoding.createEncoder();
      syncProtocol.writeSyncStep2(encoder, session.doc, stateVectorToUse);
      syncProtocol.writeSyncStep1(encoder, session.doc);
      return Buffer.from(encoding.toUint8Array(encoder));
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(
        `handleSyncStep1 error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return Buffer.alloc(0);
    }
  }

  public handleSyncStep2(
    session: YjsSizeTrackedSession,
    update: unknown,
    origin: string,
  ): Buffer {
    const rawUpdate = this.normalizeToUint8Array(update);
    if (rawUpdate.byteLength === 0) return Buffer.alloc(0);
    const inner = this.unwrapFramedUpdate(rawUpdate, false);
    const candidates = inner
      ? { primary: inner, fallback: rawUpdate }
      : { primary: rawUpdate, fallback: null };

    try {
      return this.applyValidatedUpdate(session, candidates.primary.byteLength, {
        applyToTempDoc: (tempDoc) => {
          this.applyCandidatesToDoc(tempDoc, candidates, origin);
        },
        applyToSessionDoc: (doc) => {
          const capturedChunks: Uint8Array[] = [];
          const captureUpdate = (applied: Uint8Array) => {
            if (applied.byteLength > 0) {
              capturedChunks.push(applied);
            }
          };
          doc.on('update', captureUpdate);
          try {
            this.applyCandidatesToDoc(doc, candidates, origin);
          } finally {
            doc.off('update', captureUpdate);
          }
          if (capturedChunks.length === 0) {
            return { result: Buffer.alloc(0), appliedBytes: 0 };
          }
          const captured =
            capturedChunks.length === 1
              ? capturedChunks[0]
              : Y.mergeUpdates(capturedChunks);
          const encoder = encoding.createEncoder();
          syncProtocol.writeUpdate(encoder, captured);
          return {
            result: Buffer.from(encoding.toUint8Array(encoder)),
            appliedBytes: captured.byteLength,
          };
        },
      });
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(
        `handleSyncStep2 error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return Buffer.alloc(0);
    }
  }

  public handleSyncUpdate(
    session: YjsSizeTrackedSession,
    update: unknown,
    origin: string,
  ): Buffer {
    const rawBytes = this.normalizeToUint8Array(update);
    if (rawBytes.byteLength === 0) return Buffer.alloc(0);
    const inner = this.unwrapFramedUpdate(rawBytes, true);
    const candidates = inner
      ? { primary: inner, fallback: rawBytes }
      : { primary: rawBytes, fallback: null };

    try {
      return this.applyValidatedUpdate(session, candidates.primary.byteLength, {
        applyToTempDoc: (tempDoc) => {
          this.applyCandidatesToDoc(tempDoc, candidates, origin);
        },
        applyToSessionDoc: (doc) => {
          const applied = this.applyCandidatesToDoc(doc, candidates, origin);
          const encoder = encoding.createEncoder();
          syncProtocol.writeUpdate(encoder, applied);
          return {
            result: Buffer.from(encoding.toUint8Array(encoder)),
            appliedBytes: applied.byteLength,
          };
        },
      });
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(
        `handleSyncUpdate error: ${err instanceof Error ? err.message : String(err)}`,
      );
      return Buffer.alloc(0);
    }
  }

  private applyCandidatesToDoc(
    doc: Y.Doc,
    candidates: { primary: Uint8Array; fallback: Uint8Array | null },
    origin: string,
  ): Uint8Array {
    try {
      Y.applyUpdate(doc, candidates.primary, origin);
      return candidates.primary;
    } catch (err: unknown) {
      if (err instanceof RealtimeException || !candidates.fallback) {
        throw err;
      }
      Y.applyUpdate(doc, candidates.fallback, origin);
      return candidates.fallback;
    }
  }

  private unwrapStep1StateVector(rawVector: Uint8Array): Uint8Array {
    try {
      const dec = decoding.createDecoder(rawVector);
      const msgType = decoding.readVarUint(dec);
      if (msgType === syncProtocol.messageYjsSyncStep1) {
        return decoding.readVarUint8Array(dec);
      }
    } catch (_err: unknown) {
      // Payload is already an unwrapped raw state vector
      return rawVector;
    }
    return rawVector;
  }

  private unwrapFramedUpdate(
    rawBytes: Uint8Array,
    requireFullConsumption: boolean,
  ): Uint8Array | null {
    try {
      const dec = decoding.createDecoder(rawBytes);
      const msgType = decoding.readVarUint(dec);
      if (
        msgType === syncProtocol.messageYjsUpdate ||
        msgType === syncProtocol.messageYjsSyncStep2
      ) {
        const candidate = decoding.readVarUint8Array(dec);
        if (!requireFullConsumption || dec.pos === rawBytes.length) {
          return candidate;
        }
      }
    } catch (_err: unknown) {
      // Payload is already an unwrapped raw Yjs update
      return null;
    }
    return null;
  }

  private extractRawUpdateIfPresent(
    rawBytes: Uint8Array,
    msgType: number,
  ): Uint8Array | null {
    try {
      const dec = decoding.createDecoder(rawBytes);
      const readType = decoding.readVarUint(dec);
      if (readType === msgType) {
        return decoding.readVarUint8Array(dec);
      }
    } catch (_err: unknown) {
      // Malformed inner frame falls back to null broadcast
      return null;
    }
    return null;
  }
}
