// ============================================================================
// Pure Domain: Metric Direction Inference & Overrides
// ============================================================================

import type { MetricDirection } from '../../core/types/experiments.type';

// Direction inference is a sorting convenience, not a domain taxonomy.
// Explicit caller overrides remain authoritative.
const BASE_MINIMIZE_KEYS: ReadonlySet<string> = new Set([
  'loss',
  'train_loss',
  'val_loss',
  'eval_loss',
  'test_loss',
  'perplexity',
  'wer',
  'cer',
  'p50_latency_ms',
  'p95_latency_ms',
  'p99_latency_ms',
  'latency_ms',
  'error_rate',
  'mem_mb',
  'rtt_ms',
  'jitter_ms',
  'convergence_time',
  'ppl',
  'mae',
  'rmse',
  'mse',
  'latency',
  'time',
  'memory',
  'vram',
  'vram_gb',
  'vram_mb',
  'ram',
  'ram_gb',
  'ram_mb',
  'gpu_memory',
  'peak_memory',
  'avg_rtt_ms',
  'packet_loss_pct',
  'false_positive_rate',
]);

const DEFAULT_MINIMIZE_SUFFIXES: readonly string[] = [
  '_loss',
  '/loss',
  '_perplexity',
  '_ppl',
  '_wer',
  '_cer',
  '_mae',
  '_rmse',
  '_mse',
  '_latency',
  '_latency_ms',
  '_rtt_ms',
  '_time',
  '_time_ms',
  '_time_s',
  '_loss_pct',
  '_error_rate',
  '_memory',
  '_vram',
  '_vram_gb',
  '_vram_mb',
  '_ram_gb',
  '_ram_mb',
  '_memory_mb',
  '_memory_gb',
  '_mem_mb',
  '_mem_gb',
];

export function resolveMetricDirection(
  key: string,
  overrides?: Readonly<Record<string, MetricDirection>>,
): MetricDirection {
  const directOverride = overrides?.[key];
  if (directOverride === 'minimize' || directOverride === 'maximize') {
    return directOverride;
  }
  const normalized = key.trim().toLowerCase();
  const lowerOverride = overrides?.[normalized];
  if (lowerOverride === 'minimize' || lowerOverride === 'maximize') {
    return lowerOverride;
  }
  if (BASE_MINIMIZE_KEYS.has(normalized)) {
    return 'minimize';
  }
  if (DEFAULT_MINIMIZE_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) {
    return 'minimize';
  }
  return 'maximize';
}
