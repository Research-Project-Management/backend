export interface RawMetricRow {
  id: string;
  runId: string;
  key: string;
  step: number;
  value: number;
  recordedAt: Date;
}

export interface RawRunMetricPoint {
  runId: string;
  key: string;
  step: number;
  value: number;
}
