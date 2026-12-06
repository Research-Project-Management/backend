import type { AcmDomain, MetricMap, ParamMap } from '../types/experiments.type';

export interface AcmDomainSpec {
  readonly id: AcmDomain;
  readonly label: string;
  readonly acmCategory: string;
  readonly sampleParams: ParamMap;
  readonly sampleMetrics: MetricMap;
  readonly minimizeKeys: readonly string[];
}

export const ACM_DOMAIN_SPECS: Readonly<Record<AcmDomain, AcmDomainSpec>> = {
  'ai-ml': {
    id: 'ai-ml',
    label: 'AI / Machine Learning',
    acmCategory: 'Computing methodologies',
    sampleParams: {
      backbone: 'phobert-base',
      lr: 0.00002,
      batch_size: 16,
      seed: 42,
    },
    sampleMetrics: { f1: 0.875, accuracy: 0.892, loss: 0.284 },
    minimizeKeys: [
      'loss',
      'train_loss',
      'val_loss',
      'eval_loss',
      'test_loss',
      'perplexity',
      'wer',
      'cer',
    ],
  },
  systems: {
    id: 'systems',
    label: 'Systems & Cloud',
    acmCategory: 'Computer systems organization',
    sampleParams: { nodes: 4, concurrency: 128, cache_mb: 512 },
    sampleMetrics: {
      p95_latency_ms: 14.2,
      throughput_rps: 8450,
      error_rate: 0.001,
    },
    minimizeKeys: [
      'p50_latency_ms',
      'p95_latency_ms',
      'p99_latency_ms',
      'latency_ms',
      'error_rate',
      'mem_mb',
    ],
  },
  networks: {
    id: 'networks',
    label: 'Networks & Protocols',
    acmCategory: 'Networks',
    sampleParams: {
      topology: 'mesh',
      bandwidth_mbps: 1000,
      packet_bytes: 1460,
    },
    sampleMetrics: {
      avg_rtt_ms: 8.4,
      goodput_mbps: 912.5,
      packet_loss_pct: 0.02,
    },
    minimizeKeys: [
      'avg_rtt_ms',
      'rtt_ms',
      'packet_loss_pct',
      'jitter_ms',
      'convergence_time',
    ],
  },
  databases: {
    id: 'databases',
    label: 'Databases & Information Retrieval',
    acmCategory: 'Information systems',
    sampleParams: { index_type: 'HNSW', ef_search: 64, top_k: 10 },
    sampleMetrics: { recall_at_10: 0.964, qps: 1820, query_time_ms: 3.1 },
    minimizeKeys: ['query_time_ms', 'index_size_mb'],
  },
  security: {
    id: 'security',
    label: 'Security & Privacy',
    acmCategory: 'Security and privacy',
    sampleParams: { attack_type: 'PGD', epsilon: 0.031, threshold: 0.5 },
    sampleMetrics: {
      detection_rate: 0.958,
      false_positive_rate: 0.014,
      auc_roc: 0.982,
    },
    minimizeKeys: ['false_positive_rate', 'fpr', 'encrypt_ms', 'overhead_ms'],
  },
  'software-eng': {
    id: 'software-eng',
    label: 'Software Engineering',
    acmCategory: 'Software and its engineering',
    sampleParams: { engine: 'libfuzzer', opt_level: '-O2', timeout_sec: 600 },
    sampleMetrics: {
      line_coverage_pct: 84.6,
      branch_coverage_pct: 76.2,
      bugs_found: 5,
    },
    minimizeKeys: ['compile_time_s', 'build_time_s', 'defect_density'],
  },
};

export const ALL_ACM_MINIMIZE_KEYS: ReadonlySet<string> = new Set(
  Object.values(ACM_DOMAIN_SPECS).flatMap((spec) => spec.minimizeKeys),
);

export function normalizeExperimentCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-')
    .slice(0, 32);
}
