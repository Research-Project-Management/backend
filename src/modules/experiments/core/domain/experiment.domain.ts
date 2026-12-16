import type { AcmDomain, MetricMap, ParamMap } from '../types/experiments.type';

export interface AcmDomainSpec {
  readonly id: AcmDomain;
  readonly label: string;
  readonly acmCategory: string;
  readonly subfields: readonly AcmSubfield[];
  readonly sampleParams: ParamMap;
  readonly sampleMetrics: MetricMap;
  readonly minimizeKeys: readonly string[];
}

export interface AcmSubfield {
  readonly code: string;
  readonly label: string;
}

export const ACM_DOMAIN_SPECS: Readonly<Record<AcmDomain, AcmDomainSpec>> = {
  'ai-ml': {
    id: 'ai-ml',
    label: 'Computing methodologies',
    acmCategory: 'Computing methodologies',
    subfields: [
      {
        code: '10010147.10010148',
        label: 'Symbolic and algebraic manipulation',
      },
      { code: '10010147.10010169', label: 'Parallel computing methodologies' },
      { code: '10010147.10010178', label: 'Artificial intelligence' },
      { code: '10010147.10010257', label: 'Machine learning' },
      { code: '10010147.10010341', label: 'Modeling and simulation' },
      { code: '10010147.10010371', label: 'Computer graphics' },
      {
        code: '10010147.10010919',
        label: 'Distributed computing methodologies',
      },
      {
        code: '10010147.10011777',
        label: 'Concurrent computing methodologies',
      },
    ],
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
    label: 'Computer systems organization',
    acmCategory: 'Computer systems organization',
    subfields: [
      { code: '10010520.10010521', label: 'Architectures' },
      {
        code: '10010520.10010553',
        label: 'Embedded and cyber-physical systems',
      },
      { code: '10010520.10010570', label: 'Real-time systems' },
      {
        code: '10010520.10010575',
        label: 'Dependable and fault-tolerant systems and networks',
      },
    ],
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
    label: 'Networks',
    acmCategory: 'Networks',
    subfields: [
      { code: '10003033.10003034', label: 'Network architectures' },
      { code: '10003033.10003039', label: 'Network protocols' },
      { code: '10003033.10003058', label: 'Network components' },
      { code: '10003033.10003068', label: 'Network algorithms' },
      { code: '10003033.10003079', label: 'Network performance evaluation' },
      { code: '10003033.10003083', label: 'Network properties' },
      { code: '10003033.10003099', label: 'Network services' },
      { code: '10003033.10003106', label: 'Network types' },
    ],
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
    label: 'Information systems',
    acmCategory: 'Information systems',
    subfields: [
      { code: '10002951.10002952', label: 'Data management systems' },
      { code: '10002951.10003152', label: 'Information storage systems' },
      { code: '10002951.10003227', label: 'Information systems applications' },
      { code: '10002951.10003260', label: 'World Wide Web' },
      { code: '10002951.10003317', label: 'Information retrieval' },
    ],
    sampleParams: { index_type: 'HNSW', ef_search: 64, top_k: 10 },
    sampleMetrics: { recall_at_10: 0.964, qps: 1820, query_time_ms: 3.1 },
    minimizeKeys: ['query_time_ms', 'index_size_mb'],
  },
  security: {
    id: 'security',
    label: 'Security and privacy',
    acmCategory: 'Security and privacy',
    subfields: [
      { code: '10002978.10002979', label: 'Cryptography' },
      {
        code: '10002978.10002986',
        label: 'Formal methods and theory of security',
      },
      { code: '10002978.10002991', label: 'Security services' },
      {
        code: '10002978.10002997',
        label: 'Intrusion/anomaly detection and malware mitigation',
      },
      { code: '10002978.10003001', label: 'Security in hardware' },
      { code: '10002978.10003006', label: 'Systems security' },
      { code: '10002978.10003014', label: 'Network security' },
      { code: '10002978.10003018', label: 'Database and storage security' },
      { code: '10002978.10003022', label: 'Software and application security' },
      {
        code: '10002978.10003029',
        label: 'Human and societal aspects of security and privacy',
      },
    ],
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
    label: 'Software and its engineering',
    acmCategory: 'Software and its engineering',
    subfields: [
      {
        code: '10011007.10010940',
        label: 'Software organization and properties',
      },
      { code: '10011007.10011006', label: 'Software notations and tools' },
      { code: '10011007.10011074', label: 'Software creation and management' },
    ],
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
