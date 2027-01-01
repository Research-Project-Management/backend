import {
  ACM_DOMAIN_SPECS,
  normalizeExperimentCode,
} from '@/modules/experiments/core/domain/experiment.domain';
import { EVALUATION_CAPABILITIES } from '@/modules/experiments/core/domain/evaluation-capability.domain';
import {
  asExperimentId,
  asRunId,
  parseMetricMap,
  parseParamMap,
  type RunSummary,
} from '@/modules/experiments/core/types/experiments.type';
import { resolveMetricDirection } from '@/modules/experiments/runs/domain/metric-direction.domain';
import { parseDynamicSortBy } from '@/modules/experiments/runs/domain/run-query.domain';
import { canTransitionRunStatus } from '@/modules/experiments/runs/domain/run.domain';

describe('Experiments Core Domain & Taxonomy', () => {
  it('parses param and metric maps safely without throwing', () => {
    expect(
      parseParamMap({ lr: 1e-4, bad: { nested: true }, ok: 'adam' }),
    ).toEqual({
      lr: 1e-4,
      ok: 'adam',
    });
    expect(parseMetricMap({ f1: 0.9, nan: Number.NaN, str: 'x' })).toEqual({
      f1: 0.9,
    });
  });

  it('enforces run lifecycle transitions and normalizes experiment code', () => {
    expect(canTransitionRunStatus('running', 'completed')).toBe(true);
    expect(canTransitionRunStatus('completed', 'running')).toBe(false);
    expect(normalizeExperimentCode(' exp 01/v2 ')).toBe('EXP-01-V2');
  });

  it('registers all 6 ACM CCS IT domains and infers minimize directions across domains', () => {
    expect(Object.keys(ACM_DOMAIN_SPECS)).toEqual([
      'ai-ml',
      'systems',
      'networks',
      'databases',
      'security',
      'software-eng',
    ]);
    expect(Object.values(ACM_DOMAIN_SPECS).map((spec) => spec.label)).toEqual([
      'Computing methodologies',
      'Computer systems organization',
      'Networks',
      'Information systems',
      'Security and privacy',
      'Software and its engineering',
    ]);
    expect(ACM_DOMAIN_SPECS['ai-ml'].subfields).toContainEqual({
      code: '10010147.10010257',
      label: 'Machine learning',
    });
    expect(ACM_DOMAIN_SPECS.databases.subfields).toContainEqual({
      code: '10002951.10003317',
      label: 'Information retrieval',
    });
    expect(resolveMetricDirection('p95_latency_ms')).toBe('minimize');
    expect(resolveMetricDirection('avg_rtt_ms')).toBe('minimize');
    expect(resolveMetricDirection('packet_loss_pct')).toBe('minimize');
    expect(resolveMetricDirection('false_positive_rate')).toBe('minimize');
    expect(resolveMetricDirection('recall_at_10')).toBe('maximize');
  });

  it('constructs branded RunSummary identifiers cleanly', () => {
    const sample: RunSummary = {
      id: asRunId('run-brand'),
      experimentId: asExperimentId('exp-brand'),
      name: 'branded',
      status: 'completed',
      isBaseline: false,
      isSota: false,
      hyperparameters: {},
      summaryMetrics: {},
    };
    expect(sample.id).toBe('run-brand');
  });

  it('keeps evaluation capabilities independent from ACM group taxonomy', () => {
    expect(EVALUATION_CAPABILITIES.map((capability) => capability.id)).toEqual([
      'confusion_matrix',
      'pr_curve',
      'roc_curve',
      'calibration',
      'histogram',
      'media_step',
      'eval_samples',
    ]);
    expect(
      EVALUATION_CAPABILITIES.find(
        (capability) => capability.id === 'media_step',
      ),
    ).toMatchObject({
      acceptedSignalTypes: ['artifact'],
      manualInputSupported: false,
      rendererAvailable: true,
    });
    expect(
      EVALUATION_CAPABILITIES.every(
        (capability) => capability.status === 'available',
      ),
    ).toBe(true);
  });

  it('parses dynamic run sortBy fields including status, metric:*, and param:*', () => {
    expect(parseDynamicSortBy('status')).toEqual({
      kind: 'column',
      field: 'status',
    });
    expect(parseDynamicSortBy('metric:val_loss')).toEqual({
      kind: 'metric',
      key: 'val_loss',
    });
    expect(parseDynamicSortBy('param:lr')).toEqual({
      kind: 'param',
      key: 'lr',
    });
    expect(parseDynamicSortBy('unknown_field')).toEqual({
      kind: 'column',
      field: 'createdAt',
    });
  });
});
