import * as crypto from 'node:crypto';
import { Injectable, NotFoundException } from '@nestjs/common';
import type { MetricDirection, Prisma, SweepMethod } from '@prisma/client';
import { findBestSweepRun } from '../runs/domain/analytics.domain';
import { RunRepository } from '../runs/run.repository';
import {
  asExperimentId,
  asRunId,
  parseMetricMap,
  parseParamMap,
  type ProtocolStep,
} from '../core/types/experiments.type';
import {
  buildCapsuleReadme,
  CapsuleManifestBuilder,
  computeParameterImportance,
  slugifyCapsuleName,
} from './domain/governance.domain';
import { GovernanceRepository } from './governance.repository';

@Injectable()
export class GovernanceService {
  constructor(
    private readonly repo: GovernanceRepository,
    private readonly runRepo: RunRepository,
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
    steps?: ProtocolStep[];
  }) {
    return this.repo.createProtocol({
      spaceId: input.spaceId,
      createdById: input.userId,
      code: input.code.trim().toUpperCase(),
      title: input.title.trim(),
      version: input.version?.trim() || '1.0',
      doi: input.doi ?? null,
      abstract: input.abstract ?? null,
      steps: (input.steps ?? []).map((s) => ({
        stepNumber: s.stepNumber,
        title: s.title,
        duration: s.duration ?? null,
        commandOrAction: s.commandOrAction,
        expectedOutput: s.expectedOutput ?? null,
        isVerified: s.isVerified,
      })),
    });
  }

  async updateProtocolSteps(
    spaceId: string,
    id: string,
    steps: ProtocolStep[],
  ) {
    const res = await this.repo.updateProtocol(spaceId, id, {
      steps: steps.map((s) => ({
        stepNumber: s.stepNumber,
        title: s.title,
        duration: s.duration ?? null,
        commandOrAction: s.commandOrAction,
        expectedOutput: s.expectedOutput ?? null,
        isVerified: s.isVerified,
      })),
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
  }) {
    return this.repo.createSweep({
      spaceId: input.spaceId,
      createdById: input.userId,
      experimentId: input.experimentId,
      name: input.name.trim(),
      method: input.method ?? 'manual',
      objectiveKey: input.objectiveKey.trim(),
      objectiveDirection: input.objectiveDirection ?? 'maximize',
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

    return {
      sweepId: sweep.id,
      sweep,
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
    };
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
  }) {
    const run = await this.runRepo.findById(input.spaceId, input.runId);
    if (!run) throw new NotFoundException(`Run ${input.runId} not found`);

    const manifest = new CapsuleManifestBuilder()
      .withRun({
        id: asRunId(run.id),
        name: run.name,
        status: run.status,
        hyperparameters: parseParamMap(run.hyperparameters),
        summaryMetrics: parseMetricMap(run.summaryMetrics),
      })
      .withCode({ gitBranch: run.gitBranch, gitCommit: run.gitCommit })
      .withEnvironment({
        baseImage: input.baseImage,
        dockerDigest: input.dockerDigest,
        pythonVersion: input.pythonVersion,
        cudaVersion: input.cudaVersion,
      })
      .withArtifacts(
        run.artifacts.map((link) => ({
          id: link.artifact.id,
          kind: link.artifact.kind,
          name: link.artifact.name,
          version: link.artifact.version,
          role: link.role,
          sha256: link.artifact.sha256,
        })),
      )
      .build();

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
      manifest: {
        schemaVersion: manifest.schemaVersion,
        generatedAt: manifest.generatedAt,
        run: {
          id: manifest.run.id,
          name: manifest.run.name,
          status: manifest.run.status,
          hyperparameters: manifest.run.hyperparameters,
          summaryMetrics: manifest.run.summaryMetrics,
        },
        code: manifest.code,
        environment: manifest.environment,
        artifacts: manifest.artifacts.map((a) => ({ ...a })),
        completeness: {
          score: manifest.completeness.score,
          missing: [...manifest.completeness.missing],
        },
      } satisfies Prisma.InputJsonObject,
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
