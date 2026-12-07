import * as crypto from 'node:crypto';
import { Injectable, NotFoundException, Optional } from '@nestjs/common';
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
} from './domain/hpo.domain';
import { parseSecondaryObjectives } from './domain/hpo-multiobjective.domain';
import { evaluateCapsuleAttestation } from './domain/rocrate-attestation.domain';
import { ExperimentAuditRepository } from './audit-chain.service';
import {
  buildCapsuleManifestFromRun,
  buildCapsulePreviewFileMap,
  buildCapsuleZipPayload,
  isJsonRecord as isRecord,
  serializeAttestationReport,
  serializeCapsuleManifest,
  serializeProtocolSteps,
  serializePrunerConfig,
  serializeSearchSpace,
  serializeSecondaryObjectives,
} from './governance-json.service';
import { GovernanceRepository } from './governance.repository';
import {
  type AllocateSweepTrialInput,
  executeAskSweepTrial,
} from './sweep-trial-allocator.service';

@Injectable()
export class GovernanceService {
  constructor(
    private readonly repo: GovernanceRepository,
    private readonly runRepo: RunRepository,
    @Optional()
    private readonly runService?: RunService,
    @Optional()
    private readonly auditRepo?: ExperimentAuditRepository,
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

  async askSweepTrial(input: AllocateSweepTrialInput) {
    return executeAskSweepTrial(
      {
        repo: this.repo,
        runRepo: this.runRepo,
        runService: this.runService,
      },
      input,
    );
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

    const peerRows = this.runService
      ? await this.runService.listPointsForRuns(
          peerIds,
          [sweep.objectiveKey],
          1000,
        )
      : await this.runRepo.listMetricsForRuns(peerIds, [sweep.objectiveKey]);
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
    freezeSourceRun?: boolean;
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

    const created = await this.repo.createCapsule({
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

    if (
      input.freezeSourceRun &&
      this.runService &&
      typeof this.runService.freezeRun === 'function'
    ) {
      await this.runService.freezeRun(
        input.spaceId,
        run.id,
        `Packaged into reproducibility capsule "${created.name}"`,
      );
    }

    if (this.auditRepo) {
      await this.auditRepo.appendChainedEntry({
        spaceId: input.spaceId,
        entityType: 'capsule',
        entityId: created.id,
        actorId: input.userId,
        action: input.freezeSourceRun
          ? 'capsule.created_and_run_frozen'
          : 'capsule.created',
        details: { runId: run.id, capsuleName: created.name },
      });
    }

    return created;
  }

  async attestCapsule(input: {
    spaceId: string;
    userId: string;
    capsuleId: string;
    observedMetrics: Record<string, unknown>;
    checksumsPassed?: boolean;
    tolerance?: number;
    verifierHost?: string;
  }) {
    const capsule = await this.repo.findCapsuleById(
      input.spaceId,
      input.capsuleId,
    );
    if (!capsule) {
      throw new NotFoundException(`Capsule ${input.capsuleId} not found`);
    }

    const manifestObj = isRecord(capsule.manifest) ? capsule.manifest : {};
    const runObj = isRecord(manifestObj.run) ? manifestObj.run : {};
    const claimedRaw =
      (isRecord(manifestObj.metrics) ? manifestObj.metrics : null) ??
      (isRecord(runObj.summaryMetrics) ? runObj.summaryMetrics : null) ??
      {};

    const claimedMetrics = parseMetricMap(claimedRaw);
    const observedMetrics = parseMetricMap(input.observedMetrics);
    const now = new Date();

    const evalResult = evaluateCapsuleAttestation({
      capsuleId: capsule.id,
      claimedMetrics,
      observedMetrics,
      checksumsPassed: input.checksumsPassed,
      tolerance: input.tolerance,
      verifiedAtIso: now.toISOString(),
    });

    const report = {
      ...evalResult,
      verifierHost: input.verifierHost ?? null,
      verifiedAt: now.toISOString(),
    };

    if (typeof this.repo.updateCapsule === 'function') {
      await this.repo.updateCapsule(input.spaceId, capsule.id, {
        verificationStatus: evalResult.status,
        verifiedAt: now,
        attestationHash: evalResult.attestationHash,
        attestationReport: serializeAttestationReport(report),
      });
    }

    if (this.auditRepo) {
      await this.auditRepo.appendChainedEntry({
        spaceId: input.spaceId,
        entityType: 'capsule',
        entityId: capsule.id,
        actorId: input.userId,
        action: `capsule.attested.${evalResult.status}`,
        details: {
          attestationHash: evalResult.attestationHash,
          maxRelativeDrift: evalResult.maxRelativeDrift,
        },
      });
    }

    return {
      capsuleId: capsule.id,
      ...report,
    };
  }

  async listAuditLogs(spaceId: string, entityId?: string, limit?: number) {
    if (!this.auditRepo) {
      return {
        items: [],
        chainValid: true,
        brokenAtIndex: null,
        totalEntries: 0,
      };
    }
    return this.auditRepo.listAndVerifySpaceChain({ spaceId, entityId, limit });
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
