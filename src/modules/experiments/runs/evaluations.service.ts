import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Prisma } from '@prisma/client';
import { mean, sampleStandardDeviation } from 'simple-statistics';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import { parseMetricMap, parseParamMap } from '../core/types/experiments.type';
import {
  computeCalibrationEce,
  computeTrapezoidalAuc,
  type ConfusionMatrixPayload,
  type DiagnosticCurvePayload,
  diagnoseHistogramHealth,
  diffEvaluationSamples,
  type EvalSampleRow,
  type EvaluationKind,
  type HistogramPayload,
  summarizeConfusionMatrix,
} from './domain/evaluations.domain';
import {
  computeTostEquivalence,
  estimateRequiredSeedsPower,
} from './domain/statistics-power-tost.domain';
import { computeRliableMultiBenchmarkReport } from './domain/statistics-rliable.domain';
import { EvaluationsRepository } from './evaluations.repository';
import { RunRepository } from './run.repository';
import { RunService } from './run.service';

function enrichEvaluationPayload(
  kind: string,
  payload: Record<string, unknown>,
): Record<string, unknown> {
  if (kind === 'confusion_matrix') {
    const labels = Array.isArray(payload.labels)
      ? payload.labels.map(String)
      : [];
    const matrix = Array.isArray(payload.matrix)
      ? payload.matrix.map((row) =>
          Array.isArray(row) ? row.map((v) => Number(v) || 0) : [],
        )
      : [];
    const cmPayload: ConfusionMatrixPayload = {
      labels,
      matrix,
      normalized: Boolean(payload.normalized),
    };
    return {
      ...payload,
      summary: summarizeConfusionMatrix(cmPayload),
    };
  }

  if (kind === 'pr_curve' || kind === 'roc_curve' || kind === 'calibration') {
    const pts = Array.isArray(payload.points)
      ? payload.points
          .filter((p): p is Record<string, unknown> =>
            Boolean(p && typeof p === 'object'),
          )
          .map((p) => ({
            x: Number(p.x) || 0,
            y: Number(p.y) || 0,
            ...(typeof p.threshold === 'number'
              ? { threshold: p.threshold }
              : {}),
            ...(typeof p.count === 'number' ? { count: p.count } : {}),
          }))
      : [];
    const curve: DiagnosticCurvePayload = { points: pts };
    return {
      ...payload,
      points: pts,
      auc:
        typeof payload.auc === 'number'
          ? payload.auc
          : kind !== 'calibration'
            ? computeTrapezoidalAuc(curve.points)
            : undefined,
      ece:
        typeof payload.ece === 'number'
          ? payload.ece
          : kind === 'calibration'
            ? computeCalibrationEce(curve.points)
            : undefined,
    };
  }

  if (kind === 'histogram') {
    const hist: HistogramPayload = {
      binEdges: Array.isArray(payload.binEdges)
        ? payload.binEdges.map(Number)
        : [],
      counts: Array.isArray(payload.counts) ? payload.counts.map(Number) : [],
      mean: typeof payload.mean === 'number' ? payload.mean : undefined,
      std: typeof payload.std === 'number' ? payload.std : undefined,
      min: typeof payload.min === 'number' ? payload.min : undefined,
      max: typeof payload.max === 'number' ? payload.max : undefined,
    };
    return {
      ...payload,
      gradientHealth: diagnoseHistogramHealth(hist),
    };
  }

  return payload;
}

function formatSampleCellValue(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  if (typeof raw === 'object') return JSON.stringify(raw);
  return String(raw);
}

function extractSampleRows(raw: unknown): EvalSampleRow[] {
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  const list = Array.isArray(obj.rows)
    ? obj.rows
    : Array.isArray(obj.samples)
      ? obj.samples
      : [];
  return list
    .filter((item): item is Record<string, unknown> =>
      Boolean(item && typeof item === 'object'),
    )
    .map((r, idx) => {
      const rawId = r.sampleId ?? r.id ?? r.sample_id ?? r.sampleKey;
      const sampleId =
        typeof rawId === 'string' || typeof rawId === 'number'
          ? String(rawId).trim() || `sample_${idx + 1}`
          : `sample_${idx + 1}`;
      return {
        sampleId,
        input: formatSampleCellValue(r.input ?? r.prompt ?? r.question),
        target: formatSampleCellValue(r.target ?? r.groundTruth ?? r.expected),
        prediction: formatSampleCellValue(
          r.prediction ?? r.output ?? r.predicted,
        ),
        ...(typeof r.score === 'number' ? { score: r.score } : {}),
        ...(typeof r.loss === 'number' ? { loss: r.loss } : {}),
        ...(typeof r.correct === 'boolean' ? { correct: r.correct } : {}),
        ...(typeof r.slice === 'string' && r.slice.trim()
          ? { slice: r.slice.trim() }
          : {}),
      };
    });
}

@Injectable()
export class EvaluationsService {
  constructor(
    private readonly repo: EvaluationsRepository,
    private readonly runService: RunService,
    @Optional()
    private readonly runRepo?: RunRepository,
    @Optional()
    private readonly events?: EventEmitter2,
  ) {}

  async appendEvaluations(
    spaceId: string,
    runId: string,
    entries: ReadonlyArray<{
      kind: EvaluationKind;
      key: string;
      step?: number;
      payload: Record<string, unknown>;
    }>,
  ) {
    const run = await this.runService.getById(spaceId, runId);
    if (run.isFrozen) {
      throw new BadRequestException(
        `Run "${run.name}" is frozen and prohibits appending evaluation artifacts`,
      );
    }

    const formatted = entries.map((e) => ({
      spaceId,
      runId,
      kind: e.kind,
      key: e.key.trim(),
      step: Math.max(0, Math.trunc(e.step ?? 0)),
      payload: enrichEvaluationPayload(
        e.kind,
        e.payload,
      ) as Prisma.InputJsonObject,
    }));

    const res = await this.repo.appendMany(formatted);
    if (res.count > 0) {
      const kinds = Array.from(new Set(formatted.map((f) => f.kind)));
      this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_EVALUATIONS_APPENDED, {
        spaceId,
        runId,
        count: res.count,
        kinds,
      });
    }
    return { count: res.count };
  }

  async listForRun(params: {
    spaceId: string;
    runId: string;
    kind?: string;
    key?: string;
    step?: number;
  }) {
    await this.runService.getById(params.spaceId, params.runId);
    const items = await this.repo.listForRun(params);
    const stepsSet = new Set<number>();
    for (const item of items) {
      stepsSet.add(item.step);
    }
    const availableSteps = Array.from(stepsSet).sort((a, b) => a - b);
    return {
      items: items.map((item) => ({
        ...item,
        payload: enrichEvaluationPayload(
          item.kind,
          (item.payload ?? {}) as Record<string, unknown>,
        ),
      })),
      availableSteps,
    };
  }

  async compareRunSamples(params: {
    spaceId: string;
    baselineRunId: string;
    candidateRunId: string;
    key?: string;
    slice?: string;
  }) {
    const [baseRecord, candRecord] = await Promise.all([
      this.repo.findLatestSampleSet(
        params.spaceId,
        params.baselineRunId,
        params.key,
      ),
      this.repo.findLatestSampleSet(
        params.spaceId,
        params.candidateRunId,
        params.key,
      ),
    ]);

    const baselineRows = extractSampleRows(baseRecord?.payload);
    const candidateRows = extractSampleRows(candRecord?.payload);

    return diffEvaluationSamples({
      baselineRows,
      candidateRows,
      sliceFilter: params.slice,
    });
  }

  async analyzePowerAndTost(params: {
    spaceId: string;
    runIds: readonly string[];
    metricKey: string;
    relativeMarginPct?: number;
    targetPower?: number;
  }) {
    const rows = this.runRepo
      ? await this.runRepo.findByIds(params.spaceId, params.runIds)
      : [];
    const seedKeys = new Set(['seed', 'random_seed', 'trial_id']);
    const groups = new Map<
      string,
      { label: string; isBaseline: boolean; values: number[] }
    >();

    for (const r of rows) {
      const metrics = parseMetricMap(r.summaryMetrics);
      const val = metrics[params.metricKey];
      if (typeof val !== 'number' || !Number.isFinite(val)) continue;
      const cleanParams: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(
        parseParamMap(r.hyperparameters),
      ).sort(([a], [b]) => a.localeCompare(b))) {
        if (!seedKeys.has(k.toLowerCase())) cleanParams[k] = v;
      }
      const sig = JSON.stringify(cleanParams);
      const cur = groups.get(sig) ?? {
        label:
          r.name.replace(/[-_\s]*(seed|trial)[-_\s]*\d+/i, '').trim() || r.name,
        isBaseline: false,
        values: [],
      };
      if (r.isBaseline) cur.isBaseline = true;
      cur.values.push(val);
      groups.set(sig, cur);
    }

    const entries = Array.from(groups.values());
    const baseline = entries.find((g) => g.isBaseline) ?? entries[0];
    if (!baseline) {
      return {
        baselineLabel: null,
        power: estimateRequiredSeedsPower({ targetPower: params.targetPower }),
        comparisons: [],
      };
    }

    const sampleMean = (vals: readonly number[]) =>
      vals.length > 0 ? mean([...vals]) : 0;
    const sampleStd = (vals: readonly number[]) =>
      vals.length >= 2 ? sampleStandardDeviation([...vals]) : 0;

    const baseMean = sampleMean(baseline.values);
    const baseStd = sampleStd(baseline.values);

    const comparisons = entries
      .filter((g) => g !== baseline)
      .map((cand) => {
        const tost = computeTostEquivalence({
          candidateValues: cand.values,
          baselineValues: baseline.values,
          relativeMarginPct: params.relativeMarginPct,
        });
        const candMean = sampleMean(cand.values);
        const candStd = sampleStd(cand.values);
        const pooledStd = Math.sqrt((candStd ** 2 + baseStd ** 2) / 2);
        const delta = Math.abs(candMean - baseMean);
        const power = estimateRequiredSeedsPower({
          minDetectableDelta: delta > 0 ? delta : undefined,
          observedStd: pooledStd > 1e-12 ? pooledStd : undefined,
          currentSeeds: Math.min(cand.values.length, baseline.values.length),
          targetPower: params.targetPower,
        });
        return {
          candidateLabel: cand.label,
          candidateSeeds: cand.values.length,
          baselineSeeds: baseline.values.length,
          tost,
          power,
        };
      });

    const primaryPower =
      comparisons[0]?.power ??
      estimateRequiredSeedsPower({
        observedStd: baseStd > 1e-12 ? baseStd : undefined,
        currentSeeds: baseline.values.length,
        targetPower: params.targetPower,
      });

    return {
      baselineLabel: baseline.label,
      power: primaryPower,
      comparisons,
    };
  }

  async computeRliableReport(params: {
    spaceId: string;
    runIds: readonly string[];
    metricKey: string;
    direction?: 'maximize' | 'minimize';
    baselineMethod?: string;
  }) {
    const rows = this.runRepo
      ? typeof this.runRepo.findOrderedWithRelations === 'function'
        ? await this.runRepo.findOrderedWithRelations(
            params.spaceId,
            params.runIds,
          )
        : await this.runRepo.findByIds(params.spaceId, params.runIds)
      : [];

    const records = rows
      .map((r) => {
        const metrics = parseMetricMap(r.summaryMetrics);
        const score = metrics[params.metricKey];
        if (typeof score !== 'number' || !Number.isFinite(score)) return null;
        const hp = parseParamMap(r.hyperparameters);
        const methodName =
          (typeof hp.method === 'string' && hp.method.trim()) ||
          (typeof hp.model === 'string' && hp.model.trim()) ||
          r.name.replace(/[-_\s]*(seed|trial)[-_\s]*\d+/i, '').trim() ||
          r.name;
        const expObj = 'experiment' in r ? r.experiment : undefined;
        const expCode =
          typeof expObj === 'object' &&
          expObj !== null &&
          'code' in expObj &&
          typeof expObj.code === 'string'
            ? expObj.code
            : undefined;
        const bench =
          r.benchmarkName?.trim() ||
          (typeof hp.benchmark === 'string' && hp.benchmark.trim()) ||
          (typeof hp.dataset === 'string' && hp.dataset.trim()) ||
          expCode;
        if (!bench) return null;
        return {
          runId: r.id,
          methodName,
          benchmarkName: bench,
          score,
          isBaseline: r.isBaseline,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);

    return computeRliableMultiBenchmarkReport({
      records,
      direction: params.direction,
      baselineMethod: params.baselineMethod,
    });
  }
}
