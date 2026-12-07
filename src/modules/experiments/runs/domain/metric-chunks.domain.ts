// ============================================================================
// Pure Domain: Chunked Time-Series Compression & Precomputed M4 Header Scan
// Reduces PostgreSQL physical row count & B-tree index bloat by ~256x while
// guaranteeing mathematical M4 (first, min, max, last) preservation on read.
// ============================================================================

export const METRIC_CHUNK_CAPACITY = 256;

export interface ScalarStepPoint {
  readonly step: number;
  readonly value: number;
}

export interface MetricChunkRecord {
  readonly key: string;
  readonly chunkIndex: number;
  readonly pointCount: number;
  readonly minStep: number;
  readonly maxStep: number;
  readonly firstStep: number;
  readonly firstVal: number;
  readonly lastStep: number;
  readonly lastVal: number;
  readonly minStepAt: number;
  readonly minVal: number;
  readonly maxStepAt: number;
  readonly maxVal: number;
  readonly steps: readonly number[];
  readonly values: readonly number[];
}

export type MetricChunkHeader = Omit<MetricChunkRecord, 'steps' | 'values'>;

export function buildChunkEnvelope(
  key: string,
  chunkIndex: number,
  points: readonly ScalarStepPoint[],
): MetricChunkRecord {
  const ordered = [...points].sort((a, b) => a.step - b.step);
  const steps: number[] = new Array(ordered.length);
  const values: number[] = new Array(ordered.length);

  let minStep = ordered[0]?.step ?? 0;
  let maxStep = minStep;
  let minVal = ordered[0]?.value ?? 0;
  let minStepAt = minStep;
  let maxVal = minVal;
  let maxStepAt = minStep;

  for (let i = 0; i < ordered.length; i++) {
    const pt = ordered[i];
    steps[i] = pt.step;
    values[i] = pt.value;
    if (pt.step < minStep) minStep = pt.step;
    if (pt.step > maxStep) maxStep = pt.step;
    if (pt.value < minVal) {
      minVal = pt.value;
      minStepAt = pt.step;
    }
    if (pt.value > maxVal) {
      maxVal = pt.value;
      maxStepAt = pt.step;
    }
  }

  const first = ordered[0] ?? { step: 0, value: 0 };
  const last = ordered[ordered.length - 1] ?? first;

  return {
    key,
    chunkIndex,
    pointCount: ordered.length,
    minStep,
    maxStep,
    firstStep: first.step,
    firstVal: first.value,
    lastStep: last.step,
    lastVal: last.value,
    minStepAt,
    minVal,
    maxStepAt,
    maxVal,
    steps,
    values,
  };
}

export function packMetricPointsIntoChunks(params: {
  readonly key: string;
  readonly incoming: readonly ScalarStepPoint[];
  readonly existingTail?: MetricChunkRecord | null;
  readonly capacity?: number;
}): {
  readonly updatedTail: MetricChunkRecord | null;
  readonly createdChunks: MetricChunkRecord[];
} {
  const cap = Math.max(8, params.capacity ?? METRIC_CHUNK_CAPACITY);
  const valid = params.incoming
    .filter((p) => Number.isFinite(p.step) && Number.isFinite(p.value))
    .map((p) => ({ step: Math.trunc(p.step), value: p.value }))
    .sort((a, b) => a.step - b.step);

  if (valid.length === 0) {
    return { updatedTail: null, createdChunks: [] };
  }

  let cursor = 0;
  let updatedTail: MetricChunkRecord | null = null;
  let nextChunkIndex = 0;

  if (params.existingTail && params.existingTail.pointCount > 0) {
    const tail = params.existingTail;
    if (tail.pointCount < cap) {
      const room = cap - tail.pointCount;
      const merged: ScalarStepPoint[] = [];
      for (let i = 0; i < tail.steps.length; i++) {
        merged.push({ step: tail.steps[i], value: tail.values[i] });
      }
      const slice = valid.slice(0, room);
      merged.push(...slice);
      cursor = slice.length;
      updatedTail = buildChunkEnvelope(params.key, tail.chunkIndex, merged);
      nextChunkIndex = tail.chunkIndex + 1;
    } else {
      nextChunkIndex = tail.chunkIndex + 1;
    }
  }

  const createdChunks: MetricChunkRecord[] = [];
  while (cursor < valid.length) {
    const slice = valid.slice(cursor, cursor + cap);
    createdChunks.push(buildChunkEnvelope(params.key, nextChunkIndex, slice));
    nextChunkIndex += 1;
    cursor += slice.length;
  }

  return { updatedTail, createdChunks };
}

/**
 * Extracts exact M4-preserving points from chunk headers without unpacking
 * million-point arrays when totalPoints > maxPoints * 4.
 */
export function extractM4PointsFromChunkHeaders(
  headers: readonly MetricChunkHeader[],
): ScalarStepPoint[] {
  if (headers.length === 0) return [];
  const ordered = [...headers].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const out: ScalarStepPoint[] = [];

  for (const h of ordered) {
    const candidates: ScalarStepPoint[] = [
      { step: h.firstStep, value: h.firstVal },
      { step: h.minStepAt, value: h.minVal },
      { step: h.maxStepAt, value: h.maxVal },
      { step: h.lastStep, value: h.lastVal },
    ].sort((a, b) => a.step - b.step);

    const seenSteps = new Set<string>();
    for (const pt of candidates) {
      const token = `${pt.step}:${pt.value}`;
      if (!seenSteps.has(token)) {
        seenSteps.add(token);
        out.push(pt);
      }
    }
  }

  return out;
}

export function unpackFullPointsFromChunks(
  chunks: readonly Pick<MetricChunkRecord, 'chunkIndex' | 'steps' | 'values'>[],
): ScalarStepPoint[] {
  const ordered = [...chunks].sort((a, b) => a.chunkIndex - b.chunkIndex);
  const out: ScalarStepPoint[] = [];
  for (const c of ordered) {
    const len = Math.min(c.steps.length, c.values.length);
    for (let i = 0; i < len; i++) {
      out.push({ step: c.steps[i], value: c.values[i] });
    }
  }
  return out.sort((a, b) => a.step - b.step);
}
