// ============================================================================
// Pure Domain: Metric Direction Inference & Overrides (6 ACM CCS IT Domains)
// ============================================================================

import { ALL_ACM_MINIMIZE_KEYS } from '../../core/domain/experiment.domain';
import type { MetricDirection } from '../../core/types/experiments.type';

const BASE_MINIMIZE_KEYS: ReadonlySet<string> = new Set([
  ...ALL_ACM_MINIMIZE_KEYS,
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
