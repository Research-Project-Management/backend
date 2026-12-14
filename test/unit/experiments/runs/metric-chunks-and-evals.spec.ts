import { fromPartial } from '@total-typescript/shoehorn';
import {
  computeCalibrationEce,
  computeTrapezoidalAuc,
  diagnoseHistogramHealth,
  diffEvaluationSamples,
  summarizeConfusionMatrix,
} from '@/modules/experiments/runs/domain/evaluations.domain';
import {
  downsampleByMetricKey,
  downsampleLttb,
} from '@/modules/experiments/runs/domain/lttb.domain';
import {
  extractM4PointsFromChunkHeaders,
  packMetricPointsIntoChunks,
  unpackFullPointsFromChunks,
} from '@/modules/experiments/runs/domain/metric-chunks.domain';
import { buildRunMetricsMatrix } from '@/modules/experiments/runs/domain/metrics-matrix.domain';
import type { EvaluationsRepository } from '@/modules/experiments/runs/evaluations.repository';
import { EvaluationsService } from '@/modules/experiments/runs/evaluations.service';
import type { RunRepository } from '@/modules/experiments/runs/run.repository';
import { RunService } from '@/modules/experiments/runs/run.service';

describe('Experiment Metric Chunks, LTTB Downsampling & Evaluations', () => {
  it('packs time-series into 256-point chunks and preserves exact M4 spikes from headers without unpacking', () => {
    const rawPoints = Array.from({ length: 700 }, (_, i) => ({
      step: i,
      value: i === 333 ? 98.75 : i === 512 ? -12.5 : Math.sin(i * 0.05),
    }));

    const firstBatch = packMetricPointsIntoChunks({
      key: 'train/loss',
      incoming: rawPoints.slice(0, 300),
      capacity: 256,
    });
    expect(firstBatch.createdChunks).toHaveLength(2);
    expect(firstBatch.createdChunks[0]?.pointCount).toBe(256);
    expect(firstBatch.createdChunks[1]?.pointCount).toBe(44);

    const secondBatch = packMetricPointsIntoChunks({
      key: 'train/loss',
      incoming: rawPoints.slice(300),
      existingTail: firstBatch.createdChunks[1],
      capacity: 256,
    });
    expect(secondBatch.updatedTail?.pointCount).toBe(256);

    const allChunks = [
      firstBatch.createdChunks[0]!,
      secondBatch.updatedTail!,
      ...secondBatch.createdChunks,
    ];
    const unpacked = unpackFullPointsFromChunks(allChunks);
    expect(unpacked).toHaveLength(700);

    const m4Extrema = extractM4PointsFromChunkHeaders(allChunks);
    expect(m4Extrema.some((p) => p.step === 333 && p.value === 98.75)).toBe(
      true,
    );
    expect(m4Extrema.some((p) => p.step === 512 && p.value === -12.5)).toBe(
      true,
    );
    expect(m4Extrema.length).toBeLessThanOrEqual(allChunks.length * 4);
  });

  it('projects multi-run Step × (RunId × MetricKey) matrix in 2 queries without N+1', async () => {
    const findByIds = jest.fn().mockResolvedValue([
      { id: 'r-1', spaceId: 'sp-1' },
      { id: 'r-2', spaceId: 'sp-1' },
    ]);
    const listMetricsForRuns = jest.fn().mockResolvedValue([
      { runId: 'r-1', key: 'loss', step: 1, value: 0.9 },
      { runId: 'r-1', key: 'loss', step: 2, value: 0.5 },
      { runId: 'r-2', key: 'loss', step: 1, value: 0.8 },
      { runId: 'r-2', key: 'loss', step: 2, value: 0.3 },
      { runId: 'r-2', key: 'f1', step: 2, value: 0.91 },
    ]);

    const repo = fromPartial<RunRepository>({
      findByIds,
      listMetricsForRuns,
    });
    const service = new RunService(repo);
    const matrix = await service.getMetricsMatrix('sp-1', [
      'r-1',
      'r-2',
      'r-deleted',
    ]);

    expect(findByIds).toHaveBeenCalledTimes(1);
    expect(listMetricsForRuns).toHaveBeenCalledTimes(1);
    expect(listMetricsForRuns).toHaveBeenCalledWith(['r-1', 'r-2'], undefined);

    expect(matrix.runIds).toEqual(['r-1', 'r-2']);
    expect(matrix.metricKeys).toEqual(['f1', 'loss']);
    expect(matrix.steps).toEqual([
      { step: 1, values: { 'r-1': { loss: 0.9 }, 'r-2': { loss: 0.8 } } },
      {
        step: 2,
        values: { 'r-1': { loss: 0.5 }, 'r-2': { loss: 0.3, f1: 0.91 } },
      },
    ]);
    expect(matrix.summaries['r-1'].loss).toEqual({
      min: 0.5,
      max: 0.9,
      lastValue: 0.5,
      lastStep: 2,
      count: 2,
    });
    expect(matrix.summaries['r-2'].loss).toEqual({
      min: 0.3,
      max: 0.8,
      lastValue: 0.3,
      lastStep: 2,
      count: 2,
    });
    expect(buildRunMetricsMatrix([], []).steps).toEqual([]);
  });

  it('downsamples high-frequency curves via LTTB preserving endpoints and outlier spikes', () => {
    const rawCurve = Array.from({ length: 1000 }, (_, idx) => ({
      step: idx + 1,
      value: idx + 1 === 437 ? 99.5 : 1 / Math.sqrt(idx + 1),
    }));

    const sampled = downsampleLttb(rawCurve, 40);
    expect(sampled).toHaveLength(40);
    expect(sampled[0]).toEqual(rawCurve[0]);
    expect(sampled[sampled.length - 1]).toEqual(rawCurve[rawCurve.length - 1]);
    expect(sampled.some((pt) => pt.step === 437 && pt.value === 99.5)).toBe(
      true,
    );

    const multiKey = downsampleByMetricKey(
      [
        ...rawCurve.map((p) => ({ key: 'loss', step: p.step, value: p.value })),
        ...rawCurve
          .slice(0, 10)
          .map((p) => ({ key: 'f1', step: p.step, value: p.value })),
      ],
      25,
    );
    expect(multiKey.filter((p) => p.key === 'loss')).toHaveLength(25);
    expect(multiKey.filter((p) => p.key === 'f1')).toHaveLength(10);
  });

  it('evaluates multimodal confusion matrices, PR/calibration curves, gradient histograms, and sample diffs', () => {
    const cm = summarizeConfusionMatrix({
      labels: ['cat', 'dog'],
      matrix: [
        [45, 5],
        [3, 47],
      ],
    });
    expect(cm.accuracy).toBe(0.92);
    expect(cm.macroF1).toBeGreaterThan(0.91);

    expect(
      computeTrapezoidalAuc([
        { x: 0, y: 0 },
        { x: 0, y: 1 },
        { x: 1, y: 1 },
      ]),
    ).toBe(1);
    expect(
      computeCalibrationEce([
        { x: 0.8, y: 0.8, count: 50 },
        { x: 0.4, y: 0.5, count: 50 },
      ]),
    ).toBeCloseTo(0.05, 4);

    expect(
      diagnoseHistogramHealth({
        binEdges: [-2000, 0, 2500],
        counts: [1, 10, 2],
        min: -2000,
        max: 2500,
      }),
    ).toBe('exploding');
    expect(
      diagnoseHistogramHealth({
        binEdges: [-1e-8, 0, 1e-8],
        counts: [0, 100, 0],
        min: 0,
        max: 0,
        std: 0,
      }),
    ).toBe('vanishing');

    const sampleDiff = diffEvaluationSamples({
      baselineRows: [
        {
          sampleId: 's1',
          input: 'q1',
          target: 'A',
          prediction: 'B',
          slice: 'hard',
        },
        {
          sampleId: 's2',
          input: 'q2',
          target: 'A',
          prediction: 'A',
          slice: 'easy',
        },
      ],
      candidateRows: [
        {
          sampleId: 's1',
          input: 'q1',
          target: 'A',
          prediction: 'A',
          slice: 'hard',
        },
        {
          sampleId: 's2',
          input: 'q2',
          target: 'A',
          prediction: 'C',
          slice: 'easy',
        },
      ],
    });
    expect(sampleDiff.improvements).toBe(1);
    expect(sampleDiff.regressions).toBe(1);
    expect(sampleDiff.sliceBreakdown).toHaveLength(2);
  });

  it('normalizes SDK eval_samples aliases and numeric target/prediction pairs in compareRunSamples', async () => {
    const findLatestSampleSet = jest
      .fn()
      .mockResolvedValueOnce({
        payload: {
          samples: [
            {
              id: 'ex-1',
              prompt: '6*7?',
              groundTruth: 42,
              output: 41,
              slice: 'math',
            },
            {
              id: 'ex-2',
              prompt: '9+1?',
              groundTruth: 10,
              output: 10,
              slice: 'math',
            },
            {
              sample_id: 'ex-3',
              question: 'Capital?',
              expected: 'Hanoi',
              predicted: 'HCM',
              slice: 'geo',
            },
          ],
        },
      })
      .mockResolvedValueOnce({
        payload: {
          samples: [
            {
              id: 'ex-1',
              prompt: '6*7?',
              groundTruth: 42,
              output: 42,
              slice: 'math',
            },
            {
              id: 'ex-2',
              prompt: '9+1?',
              groundTruth: 10,
              output: 9,
              slice: 'math',
            },
            {
              sample_id: 'ex-3',
              question: 'Capital?',
              expected: 'Hanoi',
              predicted: 'Hue',
              slice: 'geo',
            },
          ],
        },
      });

    const service = new EvaluationsService(
      fromPartial<EvaluationsRepository>({ findLatestSampleSet }),
      fromPartial<RunService>({}),
    );

    const diff = await service.compareRunSamples({
      spaceId: 's-1',
      baselineRunId: 'run-base',
      candidateRunId: 'run-cand',
    });

    expect(diff.totalMatched).toBe(3);
    expect(diff.improvements).toBe(1);
    expect(diff.regressions).toBe(1);
    expect(diff.persistentErrors).toBe(1);
    expect(diff.sliceBreakdown).toHaveLength(2);
  });
});
