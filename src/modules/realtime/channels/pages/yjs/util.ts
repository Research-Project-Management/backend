import { Logger } from '@nestjs/common';
import * as Y from 'yjs';
import * as syncProtocol from 'y-protocols/sync';
import * as encoding from 'lib0/encoding';
import { RedisCacheService } from '@/core';
import type {
  ExternalTextSyncPolicy,
  RelativeRangeBatchItem,
  ResolvedLineColRange,
  ResolvedRelativeRange,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { PAGES_REDIS_KEYS } from '../config';
import type { ActiveDocSession } from '../types';
import { DiffOffsetMapper, LineOffsetsIndex } from './line-offsets.index';
import { YjsCursorDiffEngine, mergeThreeWayText } from './merge';

export interface YjsSizeTrackedSession extends ActiveDocSession {
  baselineBinaryBytes?: number;
}

export function assertNever(value: never): never {
  throw new Error(
    `Unhandled discriminated union member: ${JSON.stringify(value)}`,
  );
}

export function applyTextEditsAndCapture(
  doc: Y.Doc,
  yText: Y.Text,
  currentText: string,
  nextText: string,
  origin: string,
): Uint8Array | null {
  let captured: Uint8Array | null = null;
  const capture = (update: Uint8Array) => {
    captured = captured ? Y.mergeUpdates([captured, update]) : update;
  };
  doc.on('update', capture);
  try {
    YjsCursorDiffEngine.applyEditsToYText(
      doc,
      yText,
      currentText,
      nextText,
      origin,
    );
  } finally {
    doc.off('update', capture);
  }
  return captured;
}

export function reconcileExternalTextOnSession(
  session: YjsSizeTrackedSession,
  nextText: string,
  policy: ExternalTextSyncPolicy,
  origin: 'rest-api' | 'cluster-relay' = 'rest-api',
  incomingRev?: number,
): { frame: Buffer | null; needsMergedFlush: boolean } {
  if (
    typeof incomingRev === 'number' &&
    typeof session.lastFlushedRev === 'number' &&
    incomingRev < session.lastFlushedRev
  ) {
    return { frame: null, needsMergedFlush: false };
  }

  if (session.flushTimeout) {
    clearTimeout(session.flushTimeout);
    session.flushTimeout = undefined;
  }
  if (origin === 'rest-api' && incomingRev === undefined) {
    session.lastFlushedRev = undefined;
    session.currentVersion = undefined;
  } else if (typeof incomingRev === 'number' && incomingRev >= 0) {
    session.lastFlushedRev = incomingRev;
  }

  const current = session.yText.toString();
  let targetText: string;
  switch (policy.mode) {
    case 'rebase':
      targetText =
        current !== policy.baseText && current !== nextText
          ? mergeThreeWayText(policy.baseText, nextText, current)
          : nextText;
      break;
    case 'overwrite':
      targetText = nextText;
      break;
    default:
      return assertNever(policy);
  }

  const needsMergedFlush = targetText !== nextText;

  if (current === targetText) {
    session.lastFlushedText = nextText;
    if (!needsMergedFlush) {
      session.firstUnflushedAt = undefined;
    }
    return { frame: null, needsMergedFlush };
  }

  const captured = applyTextEditsAndCapture(
    session.doc,
    session.yText,
    current,
    targetText,
    origin,
  );
  session.lastFlushedText = nextText;
  if (!needsMergedFlush) {
    session.firstUnflushedAt = undefined;
  }
  if (!captured) {
    return { frame: null, needsMergedFlush };
  }
  session.approxEncodedBytes =
    (session.approxEncodedBytes ?? 0) + captured.byteLength;
  const encoder = encoding.createEncoder();
  syncProtocol.writeUpdate(encoder, captured);
  return {
    frame: Buffer.from(encoding.toUint8Array(encoder)),
    needsMergedFlush,
  };
}

export function offsetToLineCol(
  text: string,
  rawOffset: number,
): { line: number; col: number } {
  const clamped = Math.max(0, Math.min(rawOffset, text.length));
  let line = 0;
  let lineStart = 0;
  for (let i = 0; i < clamped; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, col: clamped - lineStart };
}

export function lineColToOffset(
  text: string,
  targetLine: number,
  targetCol: number,
): number {
  const safeLine = Math.max(0, targetLine);
  const safeCol = Math.max(0, targetCol);
  let curLine = 0;
  let lineStart = 0;
  while (curLine < safeLine && lineStart <= text.length) {
    const nl = text.indexOf('\n', lineStart);
    if (nl === -1) {
      return text.length;
    }
    lineStart = nl + 1;
    curLine++;
  }
  const lineEnd = text.indexOf('\n', lineStart);
  const maxOffsetOnLine = lineEnd === -1 ? text.length : lineEnd;
  return Math.min(lineStart + safeCol, maxOffsetOnLine);
}

export function mapOffsetAcrossTextDiff(
  fromText: string,
  toText: string,
  fromOffset: number,
): number {
  return DiffOffsetMapper.fromTexts(fromText, toText).mapOffset(fromOffset);
}

function resolveAnchorBytes(
  direct: Uint8Array | null | undefined,
  base64: string | null | undefined,
): Uint8Array | null {
  if (direct && direct.byteLength > 0) return direct;
  if (!base64 || base64.length === 0) return null;
  try {
    const buf = Buffer.from(base64, 'base64');
    return buf.byteLength > 0 ? buf : null;
  } catch (_err: unknown) {
    // Malformed base64 anchor string yields null
    return null;
  }
}

function resolveSingleStructClient(
  doc: Y.Doc,
  sessionTextLength: number,
): number | null {
  if (doc.store.clients.size !== 1) return null;
  const firstEntry = doc.store.clients.entries().next().value;
  if (!firstEntry) return null;
  const [clientId, structs] = firstEntry;
  if (structs.length !== 1) return null;
  const sole = structs[0];
  if (
    sole.deleted ||
    sole.id.clock !== 0 ||
    sole.length !== sessionTextLength
  ) {
    return null;
  }
  return clientId;
}

function resolveFastOrStandardAbsIndex(
  relPos: Y.RelativePosition,
  doc: Y.Doc,
  yText: Y.Text,
  singleClient: number | null,
  sessionLen: number,
): number | null {
  if (
    singleClient !== null &&
    relPos.item !== null &&
    relPos.item.client === singleClient &&
    (relPos.tname === 'latex' || relPos.tname === null)
  ) {
    const idx = relPos.assoc < 0 ? relPos.item.clock + 1 : relPos.item.clock;
    if (idx >= 0 && idx <= sessionLen) return idx;
  }
  const abs = Y.createAbsolutePositionFromRelativePosition(relPos, doc);
  if (!abs || abs.type !== yText) return null;
  return abs.index;
}

export function resolveDocRelativeRangesBatch(
  doc: Y.Doc,
  yText: Y.Text,
  items: ReadonlyArray<RelativeRangeBatchItem>,
  targetText?: string,
): Map<string, ResolvedLineColRange> {
  const results = new Map<string, ResolvedLineColRange>();
  if (items.length === 0) return results;

  const sessionText = yText.toString();
  const sessionLen = sessionText.length;
  const singleClient = resolveSingleStructClient(doc, sessionLen);
  const referenceText = targetText ?? sessionText;
  const diffMapper = DiffOffsetMapper.fromTexts(sessionText, referenceText);
  const lineIndex = LineOffsetsIndex.fromText(referenceText);

  for (const item of items) {
    const startBytes = resolveAnchorBytes(
      item.anchorStart,
      item.startAnchorBase64,
    );
    if (!startBytes || startBytes.byteLength === 0) continue;

    try {
      const relStart = Y.decodeRelativePosition(startBytes);
      const startIndex = resolveFastOrStandardAbsIndex(
        relStart,
        doc,
        yText,
        singleClient,
        sessionLen,
      );
      if (startIndex === null) continue;

      let endIndex = startIndex;
      const endBytes = resolveAnchorBytes(item.anchorEnd, item.endAnchorBase64);
      if (endBytes && endBytes.byteLength > 0) {
        const relEnd = Y.decodeRelativePosition(endBytes);
        const resolvedEnd = resolveFastOrStandardAbsIndex(
          relEnd,
          doc,
          yText,
          singleClient,
          sessionLen,
        );
        if (resolvedEnd !== null) {
          endIndex = Math.max(startIndex, resolvedEnd);
        }
      }

      const mappedStart = diffMapper.mapOffset(startIndex);
      const mappedEnd =
        endIndex === startIndex
          ? mappedStart
          : Math.max(mappedStart, diffMapper.mapOffset(endIndex));

      const startPos = lineIndex.offsetToLineCol(mappedStart);
      const endPos =
        mappedEnd === mappedStart
          ? startPos
          : lineIndex.offsetToLineCol(mappedEnd);

      results.set(item.id, {
        startLine: startPos.line,
        startCol: startPos.col,
        endLine: endPos.line,
        endCol: endPos.col,
      });
    } catch (_err: unknown) {
      // Malformed relative position bytes fall back to line/substring relocation
      continue;
    }
  }

  return results;
}

export function resolveDocRelativeRange(
  doc: Y.Doc,
  yText: Y.Text,
  anchorStart: Uint8Array,
  anchorEnd?: Uint8Array | null,
  targetText?: string,
): ResolvedRelativeRange | null {
  if (!anchorStart || anchorStart.byteLength === 0) return null;
  const map = resolveDocRelativeRangesBatch(
    doc,
    yText,
    [
      {
        id: 'single',
        startAnchorBase64: '',
        anchorStart,
        anchorEnd: anchorEnd ?? null,
      },
    ],
    targetText,
  );
  return map.get('single') ?? null;
}

export function resolveSessionRelativeRange(
  session: ActiveDocSession,
  anchorStart: Uint8Array,
  anchorEnd?: Uint8Array | null,
  targetText?: string,
): ResolvedRelativeRange | null {
  return resolveDocRelativeRange(
    session.doc,
    session.yText,
    anchorStart,
    anchorEnd,
    targetText,
  );
}

export function resolveSessionRelativeRangesBatch(
  session: ActiveDocSession,
  items: ReadonlyArray<RelativeRangeBatchItem>,
  targetText?: string,
): Map<string, ResolvedLineColRange> {
  return resolveDocRelativeRangesBatch(
    session.doc,
    session.yText,
    items,
    targetText,
  );
}

export async function resolveColdRedisRelativeRangesBatch(
  redis: RedisCacheService | undefined,
  logger: Logger,
  applySnapshot: (doc: Y.Doc, rawBuffer: Uint8Array, origin: string) => void,
  spaceId: string,
  docId: string,
  items: ReadonlyArray<RelativeRangeBatchItem>,
  targetText?: string,
): Promise<Map<string, ResolvedLineColRange>> {
  const empty = new Map<string, ResolvedLineColRange>();
  if (
    items.length === 0 ||
    !redis ||
    !redis.isReady() ||
    typeof redis.getBuffer !== 'function'
  ) {
    return empty;
  }
  try {
    const rawBuffer = await redis.getBuffer(
      PAGES_REDIS_KEYS.yjsBinary(spaceId, docId),
    );
    if (!rawBuffer || rawBuffer.byteLength === 0) return empty;

    const tempDoc = new Y.Doc();
    try {
      const tempYText = tempDoc.getText('latex');
      applySnapshot(tempDoc, rawBuffer, 'ephemeral-resolve');
      return resolveDocRelativeRangesBatch(
        tempDoc,
        tempYText,
        items,
        targetText,
      );
    } finally {
      tempDoc.destroy();
    }
  } catch (err: unknown) {
    logger.warn(
      `Failed cold Redis RelativePosition batch resolution for ${spaceId}:${docId}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return empty;
  }
}

export async function resolveColdRedisRelativeRange(
  redis: RedisCacheService | undefined,
  logger: Logger,
  applySnapshot: (doc: Y.Doc, rawBuffer: Uint8Array, origin: string) => void,
  spaceId: string,
  docId: string,
  anchorStart: Uint8Array,
  anchorEnd?: Uint8Array | null,
  targetText?: string,
): Promise<ResolvedRelativeRange | null> {
  if (!anchorStart || anchorStart.byteLength === 0) return null;
  const map = await resolveColdRedisRelativeRangesBatch(
    redis,
    logger,
    applySnapshot,
    spaceId,
    docId,
    [
      {
        id: 'single',
        startAnchorBase64: '',
        anchorStart,
        anchorEnd: anchorEnd ?? null,
      },
    ],
    targetText,
  );
  return map.get('single') ?? null;
}
