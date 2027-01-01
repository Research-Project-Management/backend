import type { AcmDomain } from '../types/experiments.type';

export interface AcmDomainSpec {
  readonly id: AcmDomain;
  readonly label: string;
  readonly acmCategory: string;
  readonly subfields: readonly AcmSubfield[];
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
  },
};

export function normalizeExperimentCode(code: string): string {
  return code
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]/g, '-')
    .slice(0, 32);
}
