import 'dotenv/config';
import * as crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { EntityType, PrismaClient, type Prisma } from '@prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';
import {
  asExperimentId,
  asRunId,
  type RunSummary,
} from '../../src/modules/experiments/core/types/experiments.type';
import { CapsuleManifestBuilder } from '../../src/modules/experiments/governance/domain/governance.domain';
import { serializeCapsuleManifest } from '../../src/modules/experiments/governance/governance-json.service';
import { findBestSweepRun } from '../../src/modules/experiments/runs/domain/analytics.domain';
import { CHRONODB_SEED_PACK } from './experiments-seed/catalog-chronodb';
import { FLUX_SEED_PACK } from './experiments-seed/catalog-flux';
import { PERSONAL_SEED_PACK } from './experiments-seed/catalog-personal';
import { TEPO_SEED_PACK } from './experiments-seed/catalog-tepo';
import { VIETMED_SEED_PACK } from './experiments-seed/catalog-vietmed';
import {
  generateLogRows,
  generateMetricRows,
} from './experiments-seed/curves-and-logs';
import {
  buildRunProvenanceMetadata,
  buildSweepHpoMetadata,
  expandRunReplicas,
  expandSweepTrialBlueprints,
  generateUuidV7,
} from './experiments-seed/expand-blueprints';
import {
  cleanSpaceExperiments,
  insertBatchedLogs,
  insertBatchedMetrics,
  pickAuthorId,
  resolveSeedActors,
  resolveSpaceTarget,
  seedPageSyncs,
  type SeedActors,
} from './experiments-seed/project-bootstrap';
import type {
  RunBlueprint,
  SpaceSeedPack,
} from './experiments-seed/seed.types';

const ALL_SEED_PACKS: readonly SpaceSeedPack[] = [
  TEPO_SEED_PACK,
  FLUX_SEED_PACK,
  VIETMED_SEED_PACK,
  CHRONODB_SEED_PACK,
  PERSONAL_SEED_PACK,
];

interface SpaceSeedStats {
  readonly spaceLabel: string;
  readonly groups: number;
  readonly runs: number;
  readonly metrics: number;
  readonly logs: number;
  readonly sweeps: number;
  readonly artifacts: number;
  readonly lineageLinks: number;
  readonly protocols: number;
  readonly capsules: number;
  readonly tokens: number;
  readonly workItemLinks: number;
}

function requireDatabaseUrl(): string {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL environment variable is required');
  return url;
}

async function seedSingleSpace(
  prisma: PrismaClient,
  pack: SpaceSeedPack,
  actors: SeedActors,
  now: Date,
): Promise<SpaceSeedStats | null> {
  const target = await resolveSpaceTarget(prisma, pack, actors);
  if (!target) {
    console.warn(`⚠️ Skipping "${pack.label}" — target project not found.`);
    return null;
  }

  await cleanSpaceExperiments(prisma, target.spaceId, target.projectId);

  const papersInSpace = await prisma.libraryItem.findMany({
    where: { spaceId: target.spaceId, deletedAt: null },
    select: { id: true, title: true },
  });
  const workItemsInProject = target.projectId
    ? await prisma.workItem.findMany({
        where: { projectId: target.projectId, deletedAt: null },
        select: { id: true, title: true, identifier: true },
      })
    : [];

  // 1. Protocols
  const protocolIdByCode = new Map<string, string>();
  for (const proto of pack.protocols) {
    const created = await prisma.experimentProtocol.create({
      data: {
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        code: proto.code,
        title: proto.title,
        version: proto.version,
        doi: proto.doi ?? null,
        abstract: proto.abstract,
        steps: proto.steps.map((s) => ({
          stepNumber: s.stepNumber,
          title: s.title,
          duration: s.duration ?? null,
          commandOrAction: s.commandOrAction,
          expectedOutput: s.expectedOutput ?? null,
          isVerified: s.isVerified,
        })),
      },
    });
    protocolIdByCode.set(proto.code, created.id);
  }

  // 2. Artifacts
  const artifactByRef = new Map<
    string,
    {
      id: string;
      kind: string;
      name: string;
      version: string;
      sha256: string | null;
    }
  >();
  for (const art of pack.artifacts) {
    const created = await prisma.experimentArtifact.create({
      data: {
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        kind: art.kind,
        name: art.name,
        version: art.version,
        format: art.format,
        sizeBytes: art.sizeBytes,
        sha256: art.sha256,
        stage: art.stage,
        description: art.description,
        metadata: art.metadata,
      },
    });
    artifactByRef.set(art.refKey, {
      id: created.id,
      kind: created.kind,
      name: created.name,
      version: created.version,
      sha256: created.sha256,
    });
  }

  // 3. Experiment Groups
  const groupIdByCode = new Map<string, string>();
  for (const grp of pack.groups) {
    const matchedPaper = grp.paperTitleQuery
      ? papersInSpace.find((p) =>
          p.title.toLowerCase().includes(grp.paperTitleQuery!.toLowerCase()),
        )
      : undefined;

    const created = await prisma.experiment.create({
      data: {
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        code: grp.code,
        name: grp.name,
        domain: grp.domain,
        hypothesis: grp.hypothesis,
        paperRefId: matchedPaper?.id ?? papersInSpace[0]?.id ?? null,
        protocolId: grp.protocolCode
          ? (protocolIdByCode.get(grp.protocolCode) ?? null)
          : null,
        deletedAt: grp.isTrashed
          ? new Date(now.getTime() - 5 * 86_400_000)
          : null,
      },
    });
    groupIdByCode.set(grp.code, created.id);
  }

  // 4. Sweeps
  const sweepByRef = new Map<
    string,
    {
      id: string;
      objectiveKey: string;
      objectiveDirection: 'maximize' | 'minimize';
      summaries: RunSummary[];
    }
  >();
  for (const sw of pack.sweeps) {
    const expId = groupIdByCode.get(sw.groupCode);
    if (!expId) continue;
    const hpoMeta = buildSweepHpoMetadata(sw);
    const created = await prisma.experimentSweep.create({
      data: {
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        experimentId: expId,
        name: sw.name,
        method: sw.method,
        status: hpoMeta.status,
        maxTrials: hpoMeta.maxTrials,
        searchSpace: hpoMeta.searchSpace,
        prunerConfig: hpoMeta.prunerConfig,
        objectiveKey: sw.objectiveKey,
        objectiveDirection: sw.objectiveDirection,
      },
    });
    sweepByRef.set(sw.refKey, {
      id: created.id,
      objectiveKey: sw.objectiveKey,
      objectiveDirection: sw.objectiveDirection,
      summaries: [],
    });
  }

  // 5. Batch-build runs, metrics, logs, lineage, capsules, and work-item links
  const allRunBlueprints: RunBlueprint[] = [
    ...pack.runs.flatMap(expandRunReplicas),
    ...pack.sweeps.flatMap(expandSweepTrialBlueprints),
  ];

  const runRows: Prisma.ExperimentRunCreateManyInput[] = [];
  const primaryGroupId = pack.groups[0]
    ? groupIdByCode.get(pack.groups[0].code)
    : undefined;
  const primaryGroupSummaries: RunSummary[] = [];
  const metricBuffer: Prisma.ExperimentMetricCreateManyInput[] = [];
  const logBuffer: Prisma.ExperimentLogCreateManyInput[] = [];
  const lineageRows: Prisma.ExperimentRunArtifactCreateManyInput[] = [];
  const capsuleRows: Prisma.ExperimentCapsuleCreateManyInput[] = [];
  const workItemLinkRows: Prisma.WorkItemEntityLinkCreateManyInput[] = [];

  for (const rb of allRunBlueprints) {
    const experimentId = groupIdByCode.get(rb.groupCode);
    if (!experimentId) continue;

    const sweepEntry = rb.sweepRefKey
      ? sweepByRef.get(rb.sweepRefKey)
      : undefined;
    const durationMs = rb.durationMs ?? 1_800_000;
    const startedAt = new Date(
      now.getTime() - Math.round(rb.startedHoursAgo * 3_600_000),
    );
    const finishedAt =
      rb.status === 'running'
        ? null
        : new Date(startedAt.getTime() + durationMs);
    const deletedAt = rb.isTrashed
      ? new Date(startedAt.getTime() + durationMs + 3_600_000)
      : null;
    const runId = generateUuidV7(startedAt.getTime());
    const prov = buildRunProvenanceMetadata(rb, now, finishedAt);

    runRows.push({
      id: runId,
      spaceId: target.spaceId,
      experimentId,
      sweepId: sweepEntry?.id ?? null,
      protocolId: rb.protocolCode
        ? (protocolIdByCode.get(rb.protocolCode) ?? null)
        : null,
      name: rb.name,
      status: rb.status,
      device: rb.device,
      gitBranch: rb.gitBranch,
      gitCommit: rb.gitCommit,
      durationMs: rb.status === 'running' ? null : durationMs,
      hyperparameters: rb.hyperparameters,
      summaryMetrics: rb.summaryMetrics,
      systemMetadata: prov.systemMetadata,
      tags: prov.tags,
      cliCommand: prov.cliCommand,
      exitReason: prov.exitReason,
      lastHeartbeatAt: prov.lastHeartbeatAt,
      envLockText: prov.envLockText,
      gitDiffPatch: prov.gitDiffPatch,
      notes: rb.notes ?? null,
      isStarred: rb.isStarred ?? false,
      isBaseline: rb.isBaseline ?? false,
      isSota: rb.isSota ?? false,
      createdById: pickAuthorId(actors, rb.authorSlot),
      startedAt,
      finishedAt,
      deletedAt,
      createdAt: startedAt,
    });

    if (experimentId === primaryGroupId && !rb.isTrashed) {
      primaryGroupSummaries.push({
        id: asRunId(runId),
        experimentId: asExperimentId(experimentId),
        name: rb.name,
        status: rb.status,
        isBaseline: rb.isBaseline ?? false,
        isSota: rb.isSota ?? false,
        hyperparameters: rb.hyperparameters,
        summaryMetrics: rb.summaryMetrics,
      });
    }
    if (sweepEntry) {
      sweepEntry.summaries.push({
        id: asRunId(runId),
        experimentId: asExperimentId(experimentId),
        name: rb.name,
        status: rb.status,
        isBaseline: rb.isBaseline ?? false,
        isSota: rb.isSota ?? false,
        hyperparameters: rb.hyperparameters,
        summaryMetrics: rb.summaryMetrics,
      });
    }

    metricBuffer.push(
      ...generateMetricRows(runId, rb.curves, startedAt, durationMs, rb.refKey),
    );
    logBuffer.push(
      ...generateLogRows(
        runId,
        rb.name,
        rb.device,
        rb.logProfile,
        rb.status,
        startedAt,
        durationMs,
        rb.refKey,
      ),
    );

    const linkedCapsuleArtifacts: Array<{
      id: string;
      kind: string;
      name: string;
      version: string;
      role: string;
      sha256: string | null;
    }> = [];

    for (const link of rb.artifactLinks ?? []) {
      const art = artifactByRef.get(link.artifactRefKey);
      if (!art) continue;
      lineageRows.push({
        runId,
        artifactId: art.id,
        role: link.role,
      });
      linkedCapsuleArtifacts.push({
        id: art.id,
        kind: art.kind,
        name: art.name,
        version: art.version,
        role: link.role,
        sha256: art.sha256,
      });
    }

    if (rb.capsule) {
      const hasFullEnv = Boolean(
        rb.capsule.baseImage && rb.capsule.dockerDigest,
      );
      const built = new CapsuleManifestBuilder()
        .withRun({
          id: asRunId(runId),
          name: rb.name,
          status: rb.status,
          hyperparameters: rb.hyperparameters,
          summaryMetrics: rb.summaryMetrics,
        })
        .withCode({
          gitBranch: rb.gitBranch,
          gitCommit: rb.gitCommit,
        })
        .withEnvironment({
          baseImage: rb.capsule.baseImage,
          dockerDigest: rb.capsule.dockerDigest,
          pythonVersion: rb.capsule.pythonVersion,
          cudaVersion: rb.capsule.cudaVersion,
        })
        .withArtifacts(linkedCapsuleArtifacts)
        .withRubricFlags({
          hasReproCommand: hasFullEnv,
          hasEnvLock: Boolean(prov.envLockText),
          hasVerifiedProtocol: Boolean(rb.protocolCode),
        })
        .build();

      capsuleRows.push({
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        runId,
        name: rb.capsule.name,
        gitCommit: rb.gitCommit,
        baseImage: rb.capsule.baseImage ?? null,
        dockerDigest: rb.capsule.dockerDigest ?? null,
        pythonVersion: rb.capsule.pythonVersion ?? null,
        cudaVersion: rb.capsule.cudaVersion ?? null,
        reproCommand: hasFullEnv ? prov.cliCommand : null,
        gitDiffPatch: prov.gitDiffPatch,
        envLockText: prov.envLockText,
        manifest: serializeCapsuleManifest(built),
      });
    }

    if (rb.workItemQuery && workItemsInProject.length > 0 && !rb.isTrashed) {
      const q = rb.workItemQuery.toLowerCase();
      const matchedWi = workItemsInProject.find(
        (w) =>
          w.title.toLowerCase().includes(q) ||
          (w.identifier?.toLowerCase().includes(q) ?? false),
      );
      if (matchedWi) {
        workItemLinkRows.push({
          workItemId: matchedWi.id,
          entityType: EntityType.experiment,
          entityId: runId,
          description: rb.name,
          metadata: {
            kind: 'run',
            experimentId,
            runId,
            title: rb.name,
          },
        });
      }
    }
  }

  // 6. Persist runs & dependent collections in fast bulk batches
  await prisma.experimentRun.createMany({ data: runRows });

  for (const swEntry of sweepByRef.values()) {
    const best = findBestSweepRun(
      swEntry.summaries,
      swEntry.objectiveKey,
      swEntry.objectiveDirection,
    );
    if (best) {
      await prisma.experimentSweep.update({
        where: { id: swEntry.id },
        data: { bestRunId: best.bestRunId },
      });
    }
  }

  await insertBatchedMetrics(prisma, metricBuffer);
  await insertBatchedLogs(prisma, logBuffer);
  if (lineageRows.length > 0) {
    await prisma.experimentRunArtifact.createMany({
      data: lineageRows,
      skipDuplicates: true,
    });
  }
  if (capsuleRows.length > 0) {
    await prisma.experimentCapsule.createMany({ data: capsuleRows });
  }
  if (workItemLinkRows.length > 0) {
    await prisma.workItemEntityLink.createMany({
      data: workItemLinkRows,
      skipDuplicates: true,
    });
  }

  // 7. SDK Tokens
  const tokenRows: Prisma.ExperimentTokenCreateManyInput[] = pack.tokens.map(
    (tok) => {
      const deterministicHex = crypto
        .createHash('sha256')
        .update(`${target.spaceId}:${tok.name}`)
        .digest('hex')
        .slice(0, 48);
      const rawSecret = `flx_exp_${deterministicHex}`;
      return {
        spaceId: target.spaceId,
        createdById: actors.ownerId,
        name: tok.name,
        prefix: rawSecret.slice(0, 16),
        tokenHash: crypto.createHash('sha256').update(rawSecret).digest('hex'),
        lastUsedAt:
          tok.lastUsedMinutesAgo !== undefined
            ? new Date(now.getTime() - tok.lastUsedMinutesAgo * 60_000)
            : null,
        expiresAt:
          tok.expiresInDays !== undefined
            ? new Date(now.getTime() + tok.expiresInDays * 86_400_000)
            : null,
        revokedAt:
          tok.revokedDaysAgo !== undefined
            ? new Date(now.getTime() - tok.revokedDaysAgo * 86_400_000)
            : null,
      };
    },
  );
  if (tokenRows.length > 0) {
    await prisma.experimentToken.createMany({ data: tokenRows });
  }
  await seedPageSyncs(
    prisma,
    target.spaceId,
    actors.ownerId,
    primaryGroupId,
    primaryGroupSummaries,
  );

  return {
    spaceLabel: pack.label,
    groups: pack.groups.length,
    runs: runRows.length,
    metrics: metricBuffer.length,
    logs: logBuffer.length,
    sweeps: sweepByRef.size,
    artifacts: pack.artifacts.length,
    lineageLinks: lineageRows.length,
    protocols: pack.protocols.length,
    capsules: capsuleRows.length,
    tokens: tokenRows.length,
    workItemLinks: workItemLinkRows.length,
  };
}

async function main(): Promise<void> {
  const startedMs = Date.now();
  const pool = new Pool({ connectionString: requireDatabaseUrl() });
  const adapter = new PrismaPg(pool);
  const prisma = new PrismaClient({ adapter });

  try {
    console.log('🧪 Starting large-scale Experiments dataset seeder...');
    const level4MigrationSql = readFileSync(
      resolve(
        __dirname,
        '../../prisma/migrations/20261206150000_experiments_level_1_to_4_complete/migration.sql',
      ),
      'utf8',
    );
    await pool.query(level4MigrationSql);

    const actors = await resolveSeedActors(prisma);
    console.log(
      `👤 Primary researcher: ${actors.ownerEmail} (${actors.ownerId})`,
    );

    const onlyFlag = process.argv
      .find((arg) => arg.startsWith('--only='))
      ?.slice('--only='.length)
      .trim()
      .toUpperCase();
    const packsToSeed = onlyFlag
      ? ALL_SEED_PACKS.filter(
          (pack) => pack.projectIdentifier?.toUpperCase() === onlyFlag,
        )
      : ALL_SEED_PACKS;

    if (onlyFlag && packsToSeed.length === 0) {
      throw new Error(`No seed pack matched --only=${onlyFlag}`);
    }

    const now = new Date();
    const summaries: SpaceSeedStats[] = [];

    for (const pack of packsToSeed) {
      console.log(`  ↳ Seeding ${pack.label}...`);
      const stats = await seedSingleSpace(prisma, pack, actors, now);
      if (stats) summaries.push(stats);
    }

    const totals = summaries.reduce(
      (acc, s) => ({
        groups: acc.groups + s.groups,
        runs: acc.runs + s.runs,
        metrics: acc.metrics + s.metrics,
        logs: acc.logs + s.logs,
        sweeps: acc.sweeps + s.sweeps,
        artifacts: acc.artifacts + s.artifacts,
        lineageLinks: acc.lineageLinks + s.lineageLinks,
        protocols: acc.protocols + s.protocols,
        capsules: acc.capsules + s.capsules,
        tokens: acc.tokens + s.tokens,
        workItemLinks: acc.workItemLinks + s.workItemLinks,
      }),
      {
        groups: 0,
        runs: 0,
        metrics: 0,
        logs: 0,
        sweeps: 0,
        artifacts: 0,
        lineageLinks: 0,
        protocols: 0,
        capsules: 0,
        tokens: 0,
        workItemLinks: 0,
      },
    );

    console.log(
      '\n✅ Experiments seeding finished in',
      `${((Date.now() - startedMs) / 1000).toFixed(2)}s`,
    );
    console.table(summaries);
    console.log('📊 Grand Totals:', totals);
  } finally {
    await prisma.$disconnect();
    await pool.end();
  }
}

if (require.main === module) {
  main().catch((err: unknown) => {
    console.error('❌ Experiments seeder failed:', err);
    process.exit(1);
  });
}
