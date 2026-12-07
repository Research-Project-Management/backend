import * as crypto from 'node:crypto';
import {
  EntityType,
  Role,
  type Prisma,
  type PrismaClient,
} from '@prisma/client';
import type { RunSummary } from '../../../src/modules/experiments/core/types/experiments.type';
import {
  exportRunsToLatex,
  type LatexExportOptions,
} from '../../../src/modules/experiments/runs/domain/latex-export.domain';
import type { NewProjectBlueprint, SpaceSeedPack } from './seed.types';

export interface SeedActors {
  readonly ownerId: string;
  readonly ownerEmail: string;
  readonly piId: string;
  readonly fellowId: string;
  readonly reviewerId: string;
}

export interface ResolvedSpaceTarget {
  readonly spaceId: string;
  readonly projectId: string | null;
  readonly projectIdentifier: string | null;
}

export async function resolveSeedActors(
  prisma: PrismaClient,
): Promise<SeedActors> {
  const owner =
    (await prisma.user.findFirst({
      where: { email: 'ngotanthanh92.26@gmail.com' },
    })) ??
    (await prisma.user.findFirst({
      where: { status: 'active' },
      orderBy: { createdAt: 'asc' },
    }));

  if (!owner) {
    throw new Error(
      'No active user found in database. Run `pnpm run seed` or sign in first.',
    );
  }

  const pi = await prisma.user.findFirst({
    where: { email: 'admin@rpm.local' },
  });
  const fellow = await prisma.user.findFirst({
    where: { email: 'researcher@rpm.local' },
  });
  const reviewer = await prisma.user.findFirst({
    where: { email: 'reviewer@rpm.local' },
  });

  await prisma.space.upsert({
    where: { id: owner.id },
    update: {},
    create: {
      id: owner.id,
      type: 'personal',
      ownerUserId: owner.id,
    },
  });

  return {
    ownerId: owner.id,
    ownerEmail: owner.email,
    piId: pi?.id ?? owner.id,
    fellowId: fellow?.id ?? owner.id,
    reviewerId: reviewer?.id ?? owner.id,
  };
}

export function pickAuthorId(
  actors: SeedActors,
  slot?: 'owner' | 'pi' | 'fellow' | 'reviewer',
): string {
  switch (slot) {
    case 'pi':
      return actors.piId;
    case 'fellow':
      return actors.fellowId;
    case 'reviewer':
      return actors.reviewerId;
    default:
      return actors.ownerId;
  }
}

function mergeProjectModules(existing: readonly string[]): string[] {
  const required = [
    'overview',
    'work_items',
    'pages',
    'library',
    'experiments',
  ];
  const merged = [...existing];
  for (const mod of required) {
    if (!merged.includes(mod)) {
      merged.push(mod);
    }
  }
  return merged;
}

async function ensureNewProject(
  prisma: PrismaClient,
  spec: NewProjectBlueprint,
  actors: SeedActors,
): Promise<string> {
  let project = await prisma.project.findFirst({
    where: {
      createdById: actors.ownerId,
      identifier: spec.identifier,
    },
  });

  const modules = ['overview', 'work_items', 'pages', 'library', 'experiments'];

  if (!project) {
    project = await prisma.project.create({
      data: {
        name: spec.name,
        identifier: spec.identifier,
        institution: spec.institution,
        description: spec.description,
        priority: spec.priority,
        createdById: actors.ownerId,
        modules,
        workItemSequence: spec.workItems.length,
      },
    });
  } else {
    project = await prisma.project.update({
      where: { id: project.id },
      data: {
        name: spec.name,
        institution: spec.institution,
        description: spec.description,
        priority: spec.priority,
        deletedAt: null,
        isActive: true,
        modules: mergeProjectModules(project.modules),
      },
    });
  }

  await prisma.space.upsert({
    where: { id: project.id },
    update: {},
    create: {
      id: project.id,
      type: 'project',
      projectId: project.id,
    },
  });

  const memberSpecs: Array<{ userId: string; role: Role }> = [
    { userId: actors.ownerId, role: Role.owner },
    { userId: actors.piId, role: Role.coordinator },
    { userId: actors.fellowId, role: Role.contributor },
    { userId: actors.reviewerId, role: Role.reviewer },
  ];
  const seenUsers = new Set<string>();
  for (const m of memberSpecs) {
    if (seenUsers.has(m.userId)) continue;
    seenUsers.add(m.userId);
    await prisma.projectMember.upsert({
      where: {
        projectId_userId: {
          projectId: project.id,
          userId: m.userId,
        },
      },
      update: {},
      create: {
        projectId: project.id,
        userId: m.userId,
        role: m.role,
      },
    });
  }

  const stateDefs: Array<{
    name: string;
    color: string;
    group: 'backlog' | 'unstarted' | 'started' | 'completed';
    sequence: number;
    isDefault: boolean;
  }> = [
    {
      name: 'Backlog',
      color: '#6B7280',
      group: 'backlog',
      sequence: 1000,
      isDefault: true,
    },
    {
      name: 'To Do',
      color: '#94A3B8',
      group: 'unstarted',
      sequence: 2000,
      isDefault: false,
    },
    {
      name: 'In Progress',
      color: '#D97706',
      group: 'started',
      sequence: 3000,
      isDefault: false,
    },
    {
      name: 'Done',
      color: '#16A34A',
      group: 'completed',
      sequence: 4000,
      isDefault: false,
    },
  ];

  const stateByGroup = new Map<string, string>();
  for (const s of stateDefs) {
    const state = await prisma.workItemState.upsert({
      where: {
        projectId_name: {
          projectId: project.id,
          name: s.name,
        },
      },
      update: {},
      create: {
        projectId: project.id,
        name: s.name,
        color: s.color,
        group: s.group,
        sequence: s.sequence,
        isDefault: s.isDefault,
      },
    });
    stateByGroup.set(s.group, state.id);
  }

  let collection = await prisma.libraryCollection.findFirst({
    where: { spaceId: project.id, name: spec.collectionName, deletedAt: null },
  });
  if (!collection) {
    collection = await prisma.libraryCollection.create({
      data: {
        spaceId: project.id,
        createdById: actors.ownerId,
        name: spec.collectionName,
      },
    });
  }

  for (const paper of spec.papers) {
    const existingPaper = await prisma.libraryItem.findFirst({
      where: { spaceId: project.id, citationKey: paper.key, deletedAt: null },
    });
    if (!existingPaper) {
      await prisma.libraryItem.create({
        data: {
          spaceId: project.id,
          createdById: actors.ownerId,
          title: paper.title,
          abstract: paper.abstract,
          year: paper.year,
          publicationTitle: paper.pub,
          doi: paper.doi,
          citationKey: paper.key,
          contributors: {
            create: paper.authors.map((fullName, orderIndex) => ({
              creatorType: 'author',
              fullName,
              orderIndex,
            })),
          },
          collectionItems: {
            create: [{ collectionId: collection.id }],
          },
        },
      });
    }
  }

  for (const item of spec.workItems) {
    const identifier = `${spec.identifier}-${item.seq}`;
    const existingWi = await prisma.workItem.findFirst({
      where: { projectId: project.id, identifier, deletedAt: null },
    });
    const stateId =
      stateByGroup.get(item.stateGroup) ?? stateByGroup.get('backlog');
    if (!existingWi && stateId) {
      await prisma.workItem.create({
        data: {
          projectId: project.id,
          stateId,
          identifier,
          sequenceNumber: item.seq,
          rank: item.seq * 1000,
          priority: item.priority,
          title: item.title,
          content: item.content,
          completed: item.stateGroup === 'completed',
          createdById: actors.ownerId,
          assigneeId: actors.ownerId,
        },
      });
    }
  }

  return project.id;
}

export async function resolveSpaceTarget(
  prisma: PrismaClient,
  pack: SpaceSeedPack,
  actors: SeedActors,
): Promise<ResolvedSpaceTarget | null> {
  if (pack.targetKind === 'personal') {
    return {
      spaceId: actors.ownerId,
      projectId: null,
      projectIdentifier: null,
    };
  }

  if (pack.targetKind === 'new_project' && pack.newProject) {
    const projectId = await ensureNewProject(prisma, pack.newProject, actors);
    return {
      spaceId: projectId,
      projectId,
      projectIdentifier: pack.newProject.identifier,
    };
  }

  if (pack.targetKind === 'existing_project' && pack.projectIdentifier) {
    const existing =
      (await prisma.project.findFirst({
        where: {
          createdById: actors.ownerId,
          identifier: pack.projectIdentifier,
          deletedAt: null,
        },
      })) ??
      (await prisma.project.findFirst({
        where: {
          identifier: pack.projectIdentifier,
          deletedAt: null,
        },
      }));

    if (!existing) {
      return null;
    }

    await prisma.project.update({
      where: { id: existing.id },
      data: { modules: mergeProjectModules(existing.modules) },
    });

    await prisma.space.upsert({
      where: { id: existing.id },
      update: {},
      create: {
        id: existing.id,
        type: 'project',
        projectId: existing.id,
      },
    });

    return {
      spaceId: existing.id,
      projectId: existing.id,
      projectIdentifier: existing.identifier,
    };
  }

  return null;
}

export async function seedManuscriptSyncs(
  prisma: PrismaClient,
  spaceId: string,
  ownerId: string,
  primaryGroupId: string | undefined,
  groupRuns: readonly RunSummary[],
): Promise<number> {
  await prisma.experimentManuscriptSync.deleteMany({ where: { spaceId } });
  if (!primaryGroupId || groupRuns.length < 2) return 0;

  const page = await prisma.page.findFirst({
    where: { spaceId, deletedAt: null },
    orderBy: { updatedAt: 'desc' },
    select: { id: true, title: true },
  });
  if (!page) return 0;

  const completed = groupRuns.filter((r) => r.status === 'completed');
  if (completed.length < 2) return 0;

  const metricKeys = Object.keys(completed[0].summaryMetrics).slice(0, 4);
  if (metricKeys.length === 0) return 0;

  // Sync 1: Up-to-date camera-ready table (includes Baseline + SOTA)
  const mainCohort = completed.filter((r) => r.isBaseline || r.isSota);
  const mainRuns = mainCohort.length >= 2 ? mainCohort : completed.slice(0, 3);
  const mainOpts: LatexExportOptions = {
    style: 'ieee',
    metricKeys,
    caption: `${page.title} — Primary Benchmark Comparison`,
    label: 'tab:main_results',
    highlightBest: true,
    groupBySeed: false,
    useSiunitx: false,
    includeSignificance: true,
  };
  const mainLatex = exportRunsToLatex(mainRuns, mainOpts);
  await prisma.experimentManuscriptSync.create({
    data: {
      spaceId,
      experimentId: primaryGroupId,
      pageId: page.id,
      targetPath: 'tables/main_results.tex',
      tableLabel: 'tab:main_results',
      runIds: mainRuns.map((r) => r.id),
      metricKeys,
      optionsJson: {
        style: 'ieee',
        caption: mainOpts.caption ?? null,
        highlightBest: true,
        groupBySeed: false,
        useSiunitx: false,
        includeSignificance: true,
        metricDirections: {},
      },
      contentHash: crypto.createHash('sha256').update(mainLatex).digest('hex'),
      syncedById: ownerId,
    },
  });

  // Sync 2: Earlier ablation snapshot (excludes SOTA -> triggers live `new_sota_available` drift alert)
  const nonSota = completed.filter((r) => !r.isSota).slice(0, 3);
  if (nonSota.length >= 2 && completed.some((r) => r.isSota)) {
    const ablateOpts: LatexExportOptions = {
      style: 'booktabs',
      metricKeys,
      caption: 'Ablation Study Snapshot (Pre-SOTA Draft)',
      label: 'tab:ablation_draft',
      highlightBest: true,
      groupBySeed: false,
      useSiunitx: false,
      includeSignificance: true,
    };
    const ablateLatex = exportRunsToLatex(nonSota, ablateOpts);
    await prisma.experimentManuscriptSync.create({
      data: {
        spaceId,
        experimentId: primaryGroupId,
        pageId: page.id,
        targetPath: 'tables/ablation_draft.tex',
        tableLabel: 'tab:ablation_draft',
        runIds: nonSota.map((r) => r.id),
        metricKeys,
        optionsJson: {
          style: 'booktabs',
          caption: ablateOpts.caption ?? null,
          highlightBest: true,
          groupBySeed: false,
          useSiunitx: false,
          includeSignificance: true,
          metricDirections: {},
        },
        contentHash: crypto
          .createHash('sha256')
          .update(ablateLatex)
          .digest('hex'),
        syncedById: ownerId,
      },
    });
    return 2;
  }

  return 1;
}

export async function cleanSpaceExperiments(
  prisma: PrismaClient,
  spaceId: string,
  projectId: string | null,
): Promise<void> {
  if (projectId) {
    await prisma.workItemEntityLink.deleteMany({
      where: { entityType: EntityType.experiment, workItem: { projectId } },
    });
  }
  await prisma.experimentManuscriptSync.deleteMany({ where: { spaceId } });
  await prisma.experiment.deleteMany({ where: { spaceId } });
  await prisma.experimentArtifact.deleteMany({ where: { spaceId } });
  await prisma.experimentProtocol.deleteMany({ where: { spaceId } });
  await prisma.experimentToken.deleteMany({ where: { spaceId } });
}

export async function insertBatchedMetrics(
  prisma: PrismaClient,
  rows: readonly Prisma.ExperimentMetricCreateManyInput[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 5_000) {
    await prisma.experimentMetric.createMany({
      data: rows.slice(i, i + 5_000),
    });
  }
}

export async function insertBatchedLogs(
  prisma: PrismaClient,
  rows: readonly Prisma.ExperimentLogCreateManyInput[],
): Promise<void> {
  for (let i = 0; i < rows.length; i += 2_000) {
    await prisma.experimentLog.createMany({ data: rows.slice(i, i + 2_000) });
  }
}
