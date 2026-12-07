import * as crypto from 'node:crypto';
import {
  BadRequestException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  asExperimentId,
  asRunId,
  type MetricDirection,
  parseMetricMap,
  parseParamMap,
  type ProtocolStep,
  type SweepMethod,
  type SweepStatus,
} from '../core/types/experiments.type';
import {
  computeParetoFrontier,
  findBestSweepRun,
} from '../runs/domain/analytics.domain';
import { RunRepository } from '../runs/run.repository';
import { RunService } from '../runs/run.service';
import {
  buildCapsuleReadme,
  computeParameterImportance,
  slugifyCapsuleName,
} from './domain/governance.domain';
import {
  evaluateAshaPruner,
  parsePrunerConfig,
  parseSearchSpace,
  suggestNextSweepTrial,
} from './domain/hpo.domain';
import {
  parseSecondaryObjectives,
  scalarizeMultiObjectiveRuns,
} from './domain/hpo-multiobjective.domain';
import {
  buildCapsuleManifestFromRun,
  buildCapsulePreviewFileMap,
  buildCapsuleZipPayload,
  isJsonRecord as isRecord,
  serializeCapsuleManifest,
  serializeProtocolSteps,
  serializePrunerConfig,
  serializeSearchSpace,
  serializeSecondaryObjectives,
} from './governance-json.service';
import { GovernanceRepository } from './governance.repository';

@Injectable()
export class GovernanceService {
  constructor(
    private readonly repo: GovernanceRepository,
    private readonly runRepo: RunRepository,
    @Optional()
    private readonly runService?: RunService,
  ) {}

  listProtocols(spaceId: string) {
    return this.repo.listProtocols(spaceId);
  }

  createProtocol(input: {
    spaceId: string;
    userId: string;
    code: string;
    title: string;
    version?: string;
    doi?: string;
    abstract?: string;
    steps?: readonly ProtocolStep[];
  }) {
    return this.repo.createProtocol({
      spaceId: input.spaceId,
      createdById: input.userId,
      code: input.code.trim().toUpperCase(),
      title: input.title.trim(),
      version: input.version?.trim() || '1.0',
      doi: input.doi ?? null,
      abstract: input.abstract ?? null,
      steps: serializeProtocolSteps(input.steps ?? []),
    });
  }

  async updateProtocolSteps(
    spaceId: string,
    id: string,
    steps: readonly ProtocolStep[],
  ) {
    const res = await this.repo.updateProtocol(spaceId, id, {
      steps: serializeProtocolSteps(steps),
    });
    if (res.count === 0)
      throw new NotFoundException(`Protocol ${id} not found`);
    return this.repo.findProtocolById(spaceId, id);
  }

  async deleteProtocol(spaceId: string, id: string) {
    const res = await this.repo.softDeleteProtocol(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Protocol ${id} not found`);
    return { deleted: true };
  }

  listSweeps(spaceId: string, experimentId?: string) {
    return this.repo.listSweeps(spaceId, experimentId);
  }

  createSweep(input: {
    spaceId: string;
    userId: string;
    experimentId: string;
    name: string;
    method?: SweepMethod;
    objectiveKey: string;
    objectiveDirection?: MetricDirection;
    maxTrials?: number;
    searchSpace?: Record<string, unknown>;
    prunerConfig?: Record<string, unknown>;
    secondaryObjectives?: unknown;
  }) {
    const cleanSpace = parseSearchSpace(input.searchSpace);
    const cleanPruner = parsePrunerConfig(input.prunerConfig);
    const cleanSecondary = parseSecondaryObjectives(input.secondaryObjectives);

    return this.repo.createSweep({
      spaceId: input.spaceId,
      createdById: input.userId,
      experimentId: input.experimentId,
      name: input.name.trim(),
      method: input.method ?? 'manual',
      status: 'active',
      maxTrials: input.maxTrials ?? null,
      searchSpace: serializeSearchSpace(cleanSpace),
      prunerConfig: serializePrunerConfig(cleanPruner),
      secondaryObjectives: serializeSecondaryObjectives(cleanSecondary),
      objectiveKey: input.objectiveKey.trim(),
      objectiveDirection: input.objectiveDirection ?? 'maximize',
    });
  }

  async updateSweep(
    spaceId: string,
    id: string,
    input: { name?: string; status?: SweepStatus; maxTrials?: number | null },
  ) {
    const existing = await this.repo.findSweepById(spaceId, id);
    if (!existing) throw new NotFoundException(`Sweep ${id} not found`);
    await this.repo.updateSweep(spaceId, id, {
      ...(input.name !== undefined ? { name: input.name.trim() } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.maxTrials !== undefined ? { maxTrials: input.maxTrials } : {}),
    });
    return this.repo.findSweepById(spaceId, id);
  }

  async askSweepTrial(input: {
    spaceId: string;
    userId: string;
    sweepId: string;
    runName?: string;
    device?: string;
    gitBranch?: string;
    gitCommit?: string;
    tags?: readonly string[];
  }) {
    const sweep = await this.repo.findSweepById(input.spaceId, input.sweepId);
    if (!sweep) throw new NotFoundException(`Sweep ${input.sweepId} not found`);
    if (sweep.status !== 'active') {
      throw new BadRequestException(`Sweep ${sweep.name} is ${sweep.status}`);
    }
    if (
      typeof sweep.maxTrials === 'number' &&
      sweep.runs.length >= sweep.maxTrials
    ) {
      await this.repo.updateSweep(input.spaceId, sweep.id, {
        status: 'completed',
      });
      throw new BadRequestException(
        `Sweep reached maxTrials limit (${sweep.maxTrials})`,
      );
    }

    const searchSpace = parseSearchSpace(sweep.searchSpace);
    if (Object.keys(searchSpace).length === 0) {
      throw new BadRequestException(
        'Sweep does not define a hyperparameter searchSpace',
      );
    }

    const completedSummaries = sweep.runs
      .filter((row) => row.status === 'completed')
      .map((row) => ({
        id: asRunId(row.id),
        experimentId: asExperimentId(row.experimentId),
        name: row.name,
        status: row.status,
        isBaseline: row.isBaseline,
        isSota: row.isSota,
        hyperparameters: parseParamMap(row.hyperparameters),
        summaryMetrics: parseMetricMap(row.summaryMetrics),
      }));

    const trialNumber = sweep.runs.length + 1;
    const secondary = parseSecondaryObjectives(
      (sweep as { secondaryObjectives?: unknown }).secondaryObjectives,
    );
    const motpe = scalarizeMultiObjectiveRuns({
      completedRuns: completedSummaries,
      primaryKey: sweep.objectiveKey,
      primaryDirection: sweep.objectiveDirection,
      secondaryObjectives: secondary,
      trialIndex: sweep.runs.length,
    });
    const suggested = suggestNextSweepTrial({
      searchSpace,
      completedRuns: motpe.runs,
      totalTrialCount: sweep.runs.length,
      method: sweep.method,
      objectiveKey: motpe.objectiveKey,
      direction: motpe.direction,
    });

    const runName =
      input.runName?.trim() ||
      `${slugifyCapsuleName(sweep.name)}-trial-${String(trialNumber).padStart(3, '0')}`;

    const createdRun = this.runService
      ? await this.runService.create({
          spaceId: input.spaceId,
          userId: input.userId,
          experimentId: sweep.experimentId,
          sweepId: sweep.id,
          name: runName,
          status: 'running',
          device: input.device,
          gitBranch: input.gitBranch,
          gitCommit: input.gitCommit,
          hyperparameters: suggested,
          tags: input.tags,
        })
      : await this.runRepo.create({
          spaceId: input.spaceId,
          createdById: input.userId,
          experimentId: sweep.experimentId,
          sweepId: sweep.id,
          name: runName,
          status: 'running',
          hyperparameters: { ...suggested },
        });

    return {
      trialNumber,
      sweepId: sweep.id,
      runId: createdRun.id,
      runName: createdRun.name,
      objectiveKey: sweep.objectiveKey,
      objectiveDirection: sweep.objectiveDirection,
      hyperparameters: suggested,
      prunerConfig: parsePrunerConfig(sweep.prunerConfig),
    };
  }

  async evaluateAshaForRun(params: {
    spaceId: string;
    sweepId: string;
    runId: string;
    metrics: ReadonlyArray<{ key: string; step: number; value: number }>;
  }) {
    const sweep = await this.repo.findSweepById(params.spaceId, params.sweepId);
    if (!sweep) return null;
    const prunerConfig = parsePrunerConfig(sweep.prunerConfig);
    if (!prunerConfig.enabled) return null;

    const matching = params.metrics.filter(
      (m) => m.key === sweep.objectiveKey && Number.isFinite(m.value),
    );
    if (matching.length === 0) return null;
    const latest = matching.reduce((a, b) => (b.step >= a.step ? b : a));

    const peerIds = sweep.runs
      .map((r) => r.id)
      .filter((rid) => rid !== params.runId);
    if (peerIds.length === 0) return null;

    const peerRows = await this.runRepo.listMetricsForRuns(peerIds, [
      sweep.objectiveKey,
    ]);
    // For each peer run, pick the earliest value recorded at or after the rung
    const byPeer = new Map<string, { step: number; value: number }>();
    for (const row of peerRows) {
      if (row.step <= latest.step) {
        const prev = byPeer.get(row.runId);
        if (!prev || row.step >= prev.step) {
          byPeer.set(row.runId, { step: row.step, value: row.value });
        }
      }
    }

    return evaluateAshaPruner({
      config: prunerConfig,
      direction: sweep.objectiveDirection,
      currentStep: latest.step,
      currentValue: latest.value,
      peerPointsAtStep: Array.from(byPeer.values()),
    });
  }

  async analyzeSweep(spaceId: string, sweepId: string) {
    const sweep = await this.repo.findSweepById(spaceId, sweepId);
    if (!sweep) throw new NotFoundException(`Sweep ${sweepId} not found`);

    const summaries = sweep.runs.map((row) => ({
      id: asRunId(row.id),
      experimentId: asExperimentId(row.experimentId),
      name: row.name,
      status: row.status,
      isBaseline: row.isBaseline,
      isSota: row.isSota,
      hyperparameters: parseParamMap(row.hyperparameters),
      summaryMetrics: parseMetricMap(row.summaryMetrics),
    }));

    const best = findBestSweepRun(
      summaries,
      sweep.objectiveKey,
      sweep.objectiveDirection,
    );
    if (best && best.bestRunId !== sweep.bestRunId) {
      await this.repo.updateSweep(spaceId, sweepId, {
        bestRunId: best.bestRunId,
      });
    }

    const bestSummary = best
      ? (summaries.find((item) => item.id === best.bestRunId) ?? null)
      : null;
    const parameterImportance = computeParameterImportance(
      summaries,
      sweep.objectiveKey,
    );

    const prunedCount = sweep.runs.filter(
      (r) => r.exitReason === 'pruned_asha',
    ).length;

    const secondaryObjectives = parseSecondaryObjectives(
      (sweep as { secondaryObjectives?: unknown }).secondaryObjectives,
    );
    const dirMap: Record<string, MetricDirection> = {
      [sweep.objectiveKey]: sweep.objectiveDirection,
    };
    for (const sec of secondaryObjectives) dirMap[sec.key] = sec.direction;
    const paretoOptimalRunIds = computeParetoFrontier(
      summaries,
      [sweep.objectiveKey, ...secondaryObjectives.map((s) => s.key)],
      dirMap,
    );

    return {
      sweepId: sweep.id,
      sweep,
      searchSpace: parseSearchSpace(sweep.searchSpace),
      prunerConfig: parsePrunerConfig(sweep.prunerConfig),
      secondaryObjectives,
      paretoOptimalRunIds,
      bestRunId: best?.bestRunId ?? null,
      bestValue: best?.bestValue ?? null,
      bestRun:
        best && bestSummary
          ? {
              id: bestSummary.id,
              name: bestSummary.name,
              objectiveValue: best.bestValue,
            }
          : null,
      parameterImportance,
      trialCount: summaries.length,
      prunedCount,
    };
  }

  async deleteSweep(spaceId: string, id: string) {
    const res = await this.repo.deleteSweep(spaceId, id);
    if (res.count === 0) throw new NotFoundException(`Sweep ${id} not found`);
    return { deleted: true };
  }

  listCapsules(spaceId: string, runId?: string) {
    return this.repo.listCapsules(spaceId, runId);
  }

  async getCapsuleBundle(spaceId: string, id: string) {
    const capsule = await this.repo.findCapsuleById(spaceId, id);
    if (!capsule) throw new NotFoundException(`Capsule ${id} not found`);

    return {
      id: capsule.id,
      name: capsule.name,
      filenameSlug: slugifyCapsuleName(capsule.name),
      manifestJson: `${JSON.stringify(capsule.manifest, null, 2)}\n`,
      readmeMarkdown: buildCapsuleReadme({
        name: capsule.name,
        gitCommit: capsule.gitCommit,
        baseImage: capsule.baseImage,
        pythonVersion: capsule.pythonVersion,
        cudaVersion: capsule.cudaVersion,
        dockerDigest: capsule.dockerDigest,
        manifest: capsule.manifest,
      }),
      files: buildCapsulePreviewFileMap(capsule),
    };
  }

  async getCapsuleArchiveZip(spaceId: string, id: string) {
    const capsule = await this.repo.findCapsuleById(spaceId, id);
    if (!capsule) throw new NotFoundException(`Capsule ${id} not found`);
    return buildCapsuleZipPayload(capsule);
  }

  async createCapsule(input: {
    spaceId: string;
    userId: string;
    runId: string;
    name: string;
    dockerDigest?: string;
    baseImage?: string;
    pythonVersion?: string;
    cudaVersion?: string;
    reproCommand?: string;
    gitDiffPatch?: string;
    envLockText?: string;
  }) {
    const run = await this.runRepo.findById(input.spaceId, input.runId);
    if (!run) throw new NotFoundException(`Run ${input.runId} not found`);

    const resolvedReproCommand =
      input.reproCommand?.trim() || run.cliCommand?.trim() || null;
    const resolvedGitDiff = input.gitDiffPatch ?? run.gitDiffPatch ?? null;
    const resolvedEnvLock = input.envLockText ?? run.envLockText ?? null;

    let hasVerifiedProtocol = false;
    if (run.protocolId) {
      const proto = await this.repo.findProtocolById(
        input.spaceId,
        run.protocolId,
      );
      if (proto && Array.isArray(proto.steps) && proto.steps.length > 0) {
        hasVerifiedProtocol = proto.steps.every(
          (s) => isRecord(s) && s.isVerified === true,
        );
      }
    }

    const manifest = buildCapsuleManifestFromRun({
      run,
      environment: {
        baseImage: input.baseImage,
        dockerDigest: input.dockerDigest,
        pythonVersion: input.pythonVersion,
        cudaVersion: input.cudaVersion,
      },
      flags: {
        hasReproCommand: Boolean(resolvedReproCommand),
        hasEnvLock: Boolean(resolvedEnvLock),
        hasVerifiedProtocol,
      },
    });

    return this.repo.createCapsule({
      spaceId: input.spaceId,
      createdById: input.userId,
      runId: run.id,
      name: input.name.trim(),
      gitCommit: run.gitCommit,
      dockerDigest: input.dockerDigest ?? null,
      baseImage: input.baseImage ?? null,
      pythonVersion: input.pythonVersion ?? null,
      cudaVersion: input.cudaVersion ?? null,
      reproCommand: resolvedReproCommand,
      gitDiffPatch: resolvedGitDiff,
      envLockText: resolvedEnvLock,
      manifest: serializeCapsuleManifest(manifest),
    });
  }

  async deleteCapsule(spaceId: string, id: string) {
    const res = await this.repo.deleteCapsule(spaceId, id);
    if (res.count === 0) throw new NotFoundException(`Capsule ${id} not found`);
    return { deleted: true };
  }

  listTokens(spaceId: string) {
    return this.repo.listTokens(spaceId);
  }

  async issueToken(
    spaceId: string,
    userId: string,
    name: string,
    expiresAt?: Date,
  ) {
    const rawSecret = `flx_exp_${crypto.randomBytes(24).toString('hex')}`;
    const prefix = rawSecret.slice(0, 16);
    const tokenHash = crypto
      .createHash('sha256')
      .update(rawSecret)
      .digest('hex');

    const record = await this.repo.createToken({
      spaceId,
      createdById: userId,
      name: name.trim(),
      prefix,
      tokenHash,
      expiresAt: expiresAt ?? null,
    });

    return {
      id: record.id,
      name: record.name,
      prefix: record.prefix,
      token: rawSecret,
      createdAt: record.createdAt,
    };
  }

  async revokeToken(spaceId: string, id: string) {
    const res = await this.repo.revokeToken(spaceId, id);
    if (res.count === 0) throw new NotFoundException(`Token ${id} not found`);
    return { revoked: true };
  }
}
