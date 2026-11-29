import { Injectable, Logger } from '@nestjs/common';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import * as decoding from 'lib0/decoding';
import {
  RealtimeException,
  RealtimeValidationFailedException,
} from '../../../core/errors';
import { PAGES_REALTIME_DEFAULTS, PagesRealtimeConfigService } from '../config';
import type { ActiveDocSession, SyncMessageResult } from '../types';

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
        `Malformed Yjs sync frame rejected: ${(err as Error)?.message}`,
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
    let approxChars = 0;
    for (const item of doc.share.values()) {
      const anyItem = item as unknown as { length?: number };
      if (typeof anyItem?.length === 'number') {
        approxChars += anyItem.length;
      }
    }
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
  ): void {
    // 1. Plain-text UTF-8 cap (matches Docstore LineArray / Overleaf 2 MiB limit)
    const yText = doc.getText('latex');
    if (yText.length * 3 > maxTextLengthBytes) {
      const textBytes = Buffer.byteLength(yText.toJSON(), 'utf8');
      if (textBytes > maxTextLengthBytes) {
        throw new RealtimeValidationFailedException(
          `Document text length exceeded limit (${textBytes} > ${maxTextLengthBytes} bytes)`,
        );
      }
    }

    // 2. Binary Yjs state cap (protects RAM/Redis from CRDT metadata & tombstone bloat)
    if (maxDocumentSizeBytes > 1024) {
      let approxChars = 0;
      for (const item of doc.share.values()) {
        const anyItem = item as unknown as { length?: number };
        if (typeof anyItem?.length === 'number') {
          approxChars += anyItem.length;
        }
      }
      if (
        approxChars * 3 + approxEncodedBytes <=
        maxDocumentSizeBytes - 64 * 1024
      ) {
        return;
      }
    }

    const encoded = Y.encodeStateAsUpdate(doc);
    if (encoded.byteLength > maxDocumentSizeBytes) {
      throw new RealtimeValidationFailedException(
        `Document size limit exceeded after update (${encoded.byteLength} > ${maxDocumentSizeBytes} bytes)`,
      );
    }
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
    session: ActiveDocSession,
    applyAction: (targetDoc: Y.Doc) => void,
    incomingBytes = 0,
  ): void {
    const doc = session.doc;
    const maxDocSize = this.maxDocumentSizeBytes;
    const maxTextLength = this.maxTextLengthBytes;
    let approxChars = 0;
    for (const item of doc.share.values()) {
      const anyItem = item as unknown as { length?: number };
      if (typeof anyItem?.length === 'number') {
        approxChars += anyItem.length;
      }
    }
    const approxCumulative = (session.approxEncodedBytes ?? 0) + incomingBytes;
    if (
      maxDocSize <= 1024 ||
      approxChars * 3 + incomingBytes > maxTextLength ||
      approxChars * 3 + approxCumulative > maxDocSize / 2
    ) {
      const tempDoc = new Y.Doc();
      try {
        tempDoc.getText('latex');
        Y.applyUpdate(tempDoc, Y.encodeStateAsUpdate(doc));
        applyAction(tempDoc);
        this.validator.validatePostApplySize(
          tempDoc,
          maxDocSize,
          approxCumulative,
          maxTextLength,
        );
      } finally {
        tempDoc.destroy();
      }
    }
  }

  public handleSyncMessage(
    session: ActiveDocSession,
    projectId: string,
    docId: string,
    data: unknown,
    origin: string,
  ): SyncMessageResult {
    const rawBytes = this.normalizeToUint8Array(data);
    if (!rawBytes || rawBytes.length === 0) {
      return { reply: null, broadcastUpdate: null };
    }

    try {
      const peekDec = decoding.createDecoder(rawBytes);
      const peekMsgType = decoding.readVarUint(peekDec);
      if (
        peekMsgType === syncProtocol.messageYjsUpdate ||
        peekMsgType === syncProtocol.messageYjsSyncStep2
      ) {
        this.validator.validatePreApplySize(
          session.doc,
          rawBytes.byteLength,
          this.maxDocumentSizeBytes,
        );
        this.assertPostApplySizeBeforeMutation(
          session,
          (tempDoc) => {
            const tempDec = decoding.createDecoder(rawBytes);
            const tempEnc = encoding.createEncoder();
            syncProtocol.readSyncMessage(tempDec, tempEnc, tempDoc, origin);
          },
          rawBytes.byteLength,
        );
      }

      const decoder = decoding.createDecoder(rawBytes);
      const encoder = encoding.createEncoder();
      const msgType = syncProtocol.readSyncMessage(
        decoder,
        encoder,
        session.doc,
        origin,
      );

      let reply: Buffer | null = null;
      if (encoding.length(encoder) > 0) {
        reply = Buffer.from(encoding.toUint8Array(encoder));
      }

      let broadcastUpdate: Buffer | null = null;
      if (
        msgType === syncProtocol.messageYjsUpdate ||
        msgType === syncProtocol.messageYjsSyncStep2
      ) {
        session.approxEncodedBytes =
          (session.approxEncodedBytes ?? 0) + rawBytes.byteLength;
        this.validator.validatePostApplySize(
          session.doc,
          this.maxDocumentSizeBytes,
          session.approxEncodedBytes,
          this.maxTextLengthBytes,
        );
        const updateEncoder = encoding.createEncoder();
        const rawUpdate = this.extractRawUpdateIfPresent(rawBytes, msgType);
        if (rawUpdate) {
          syncProtocol.writeUpdate(updateEncoder, rawUpdate);
          broadcastUpdate = Buffer.from(encoding.toUint8Array(updateEncoder));
        }
      }

      return { reply, broadcastUpdate, msgType };
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(
        `Failed to decode or process sync message for ${projectId}:${docId}: ${(err as Error)?.message}`,
      );
      return { reply: null, broadcastUpdate: null };
    }
  }

  public handleSyncStep1(
    session: ActiveDocSession,
    stateVector: unknown,
  ): Buffer {
    const rawVector = this.normalizeToUint8Array(stateVector);
    try {
      let stateVectorToUse = rawVector;
      try {
        const dec = decoding.createDecoder(rawVector);
        const msgType = decoding.readVarUint(dec);
        if (msgType === syncProtocol.messageYjsSyncStep1) {
          stateVectorToUse = decoding.readVarUint8Array(dec);
        }
      } catch {
        // Direct raw state vector
      }

      const encoder = encoding.createEncoder();
      syncProtocol.writeSyncStep2(encoder, session.doc, stateVectorToUse);
      syncProtocol.writeSyncStep1(encoder, session.doc);
      return Buffer.from(encoding.toUint8Array(encoder));
    } catch (err: unknown) {
      this.logger.warn(`handleSyncStep1 error: ${(err as Error)?.message}`);
      return Buffer.alloc(0);
    }
  }

  public handleSyncStep2(
    session: ActiveDocSession,
    update: unknown,
    origin: string,
  ): void {
    const rawUpdate = this.normalizeToUint8Array(update);
    if (!rawUpdate || rawUpdate.length === 0) return;

    this.validator.validatePreApplySize(
      session.doc,
      rawUpdate.byteLength,
      this.maxDocumentSizeBytes,
    );

    try {
      const dec = decoding.createDecoder(rawUpdate);
      const msgType = decoding.readVarUint(dec);
      if (
        msgType === syncProtocol.messageYjsSyncStep2 ||
        msgType === syncProtocol.messageYjsUpdate
      ) {
        const innerUpdate = decoding.readVarUint8Array(dec);
        this.assertPostApplySizeBeforeMutation(
          session,
          (tempDoc) => {
            Y.applyUpdate(tempDoc, innerUpdate, origin);
          },
          innerUpdate.byteLength,
        );
        Y.applyUpdate(session.doc, innerUpdate, origin);
        this.validator.validatePostApplySize(
          session.doc,
          this.maxDocumentSizeBytes,
          0,
          this.maxTextLengthBytes,
        );
        return;
      }
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
    }

    try {
      this.assertPostApplySizeBeforeMutation(
        session,
        (tempDoc) => {
          Y.applyUpdate(tempDoc, rawUpdate, origin);
        },
        rawUpdate.byteLength,
      );
      Y.applyUpdate(session.doc, rawUpdate, origin);
      this.validator.validatePostApplySize(
        session.doc,
        this.maxDocumentSizeBytes,
        0,
        this.maxTextLengthBytes,
      );
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(`handleSyncStep2 error: ${(err as Error)?.message}`);
    }
  }

  public handleSyncUpdate(
    session: ActiveDocSession,
    update: unknown,
    origin: string,
  ): Buffer {
    const rawBytes = this.normalizeToUint8Array(update);
    if (!rawBytes || rawBytes.length === 0) return Buffer.alloc(0);

    this.validator.validatePreApplySize(
      session.doc,
      rawBytes.byteLength,
      this.maxDocumentSizeBytes,
    );

    try {
      let updateToApply: Uint8Array = rawBytes;
      try {
        const dec = decoding.createDecoder(rawBytes);
        const msgType = decoding.readVarUint(dec);
        if (
          msgType === syncProtocol.messageYjsUpdate ||
          msgType === syncProtocol.messageYjsSyncStep2
        ) {
          const candidate = decoding.readVarUint8Array(dec);
          if (dec.pos === rawBytes.length) {
            updateToApply = candidate;
          }
        }
      } catch {
        // Direct update bytes
      }

      this.assertPostApplySizeBeforeMutation(
        session,
        (tempDoc) => {
          try {
            Y.applyUpdate(tempDoc, updateToApply, origin);
          } catch (applyErr) {
            if (updateToApply !== rawBytes) {
              Y.applyUpdate(tempDoc, rawBytes, origin);
            } else {
              throw applyErr;
            }
          }
        },
        updateToApply.byteLength,
      );

      try {
        Y.applyUpdate(session.doc, updateToApply, origin);
      } catch (applyErr) {
        if (updateToApply !== rawBytes) {
          Y.applyUpdate(session.doc, rawBytes, origin);
          updateToApply = rawBytes;
        } else {
          throw applyErr;
        }
      }

      this.validator.validatePostApplySize(
        session.doc,
        this.maxDocumentSizeBytes,
        0,
        this.maxTextLengthBytes,
      );

      const encoder = encoding.createEncoder();
      syncProtocol.writeUpdate(encoder, updateToApply);
      return Buffer.from(encoding.toUint8Array(encoder));
    } catch (err: unknown) {
      if (err instanceof RealtimeException) {
        throw err;
      }
      this.logger.warn(`handleSyncUpdate error: ${(err as Error)?.message}`);
      return Buffer.alloc(0);
    }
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
    } catch {
      // Fallback
    }
    return null;
  }
}
