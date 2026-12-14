// ============================================================================
// Pure Domain: Largest-Triangle-Three-Buckets (LTTB) Time-Series Downsampling
// Reference: Sveinn Steinarsson (2013), "Downsampling Time Series for Visual
// Representation", MSc Thesis, University of Iceland.
// ============================================================================

export interface StepValuePoint {
  readonly step: number;
  readonly value: number;
}

export interface KeyedStepValuePoint extends StepValuePoint {
  readonly key: string;
}

/**
 * Downsamples an ordered time-series using Largest-Triangle-Three-Buckets (LTTB)
 * in O(N) time while preserving exact endpoints and local extrema/spikes.
 */
export function downsampleLttb<T extends StepValuePoint>(
  points: readonly T[],
  threshold: number,
): T[] {
  const n = points.length;
  const cap = Math.max(3, Math.floor(threshold));
  if (n <= cap) return [...points];

  const sampled: T[] = [points[0]];
  const bucketSize = (n - 2) / (cap - 2);
  let prevSelectedIndex = 0;

  for (let i = 0; i < cap - 2; i += 1) {
    const avgRangeStart = Math.min(n - 1, Math.floor((i + 1) * bucketSize) + 1);
    const avgRangeEnd = Math.min(n, Math.floor((i + 2) * bucketSize) + 1);
    const avgLen = Math.max(1, avgRangeEnd - avgRangeStart);

    let avgStep = 0;
    let avgVal = 0;
    for (let j = avgRangeStart; j < avgRangeEnd; j += 1) {
      avgStep += points[j].step;
      avgVal += points[j].value;
    }
    avgStep /= avgLen;
    avgVal /= avgLen;

    const rangeOffs = Math.min(n - 2, Math.floor(i * bucketSize) + 1);
    const rangeTo = Math.min(n - 1, Math.floor((i + 1) * bucketSize) + 1);

    const pointA = points[prevSelectedIndex];
    let maxArea = -1;
    let nextSelectedIndex = rangeOffs;

    for (let k = rangeOffs; k < rangeTo; k += 1) {
      const candidate = points[k];
      const area = Math.abs(
        (pointA.step - avgStep) * (candidate.value - pointA.value) -
          (pointA.step - candidate.step) * (avgVal - pointA.value),
      );
      if (area > maxArea) {
        maxArea = area;
        nextSelectedIndex = k;
      }
    }

    sampled.push(points[nextSelectedIndex]);
    prevSelectedIndex = nextSelectedIndex;
  }

  sampled.push(points[n - 1]);
  return sampled;
}

/**
 * Groups multi-metric points by `key`, sorts by `step`, and applies LTTB per key.
 */
export function downsampleByMetricKey<T extends KeyedStepValuePoint>(
  points: readonly T[],
  maxPointsPerKey: number,
): T[] {
  if (maxPointsPerKey <= 0 || points.length <= maxPointsPerKey) {
    return [...points].sort(
      (a, b) => a.key.localeCompare(b.key) || a.step - b.step,
    );
  }

  const byKey = new Map<string, T[]>();
  for (const pt of points) {
    const bucket = byKey.get(pt.key);
    if (bucket) bucket.push(pt);
    else byKey.set(pt.key, [pt]);
  }

  const out: T[] = [];
  const sortedKeys = Array.from(byKey.keys()).sort();
  for (const k of sortedKeys) {
    const group = byKey.get(k) ?? [];
    group.sort((a, b) => a.step - b.step);
    out.push(...downsampleLttb(group, maxPointsPerKey));
  }
  return out;
}
