import { Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';

@Injectable()
export class ExperimentRepository {
  constructor(private readonly prisma: PrismaService) {}

  listBySpace(spaceId: string, includeDeleted = false, paperRefId?: string) {
    return this.prisma.experiment.findMany({
      where: {
        spaceId,
        ...(includeDeleted ? {} : { deletedAt: null }),
        ...(paperRefId ? { paperRefId } : {}),
      },
      include: { _count: { select: { runs: { where: { deletedAt: null } } } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  findById(spaceId: string, id: string) {
    return this.prisma.experiment.findFirst({
      where: { id, spaceId },
      include: { _count: { select: { runs: { where: { deletedAt: null } } } } },
    });
  }

  create(data: Prisma.ExperimentUncheckedCreateInput) {
    return this.prisma.experiment.create({ data });
  }

  update(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentUncheckedUpdateInput,
  ) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: null },
      data,
    });
  }

  softDelete(spaceId: string, id: string) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: null },
      data: { deletedAt: new Date() },
    });
  }

  restore(spaceId: string, id: string) {
    return this.prisma.experiment.updateMany({
      where: { id, spaceId, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
  }

  hardDeleteTrashed(spaceId: string, id: string) {
    return this.prisma.experiment.deleteMany({
      where: { id, spaceId, deletedAt: { not: null } },
    });
  }

  async getDeletionImpact(spaceId: string, id: string) {
    const runs = await this.prisma.experimentRun.findMany({
      where: { spaceId, experimentId: id },
      select: { id: true },
    });
    const runIds = runs.map((r) => r.id);
    const [capsuleCount, syncs] = await Promise.all([
      runIds.length > 0
        ? this.prisma.experimentCapsule.count({
            where: { spaceId, runId: { in: runIds } },
          })
        : Promise.resolve(0),
      this.prisma.experimentPageSync.findMany({
        where: {
          spaceId,
          OR: [
            { experimentId: id },
            ...(runIds.length > 0 ? [{ runIds: { hasSome: runIds } }] : []),
          ],
        },
        select: { targetPath: true },
      }),
    ]);

    return {
      runCount: runIds.length,
      capsuleCount,
      pageSyncCount: syncs.length,
      affectedPaths: Array.from(new Set(syncs.map((s) => s.targetPath))),
    };
  }

  findProtocolInSpace(spaceId: string, protocolId: string) {
    return this.prisma.experimentProtocol.findFirst({
      where: { id: protocolId, spaceId, deletedAt: null },
      select: { id: true },
    });
  }

  findLibraryItemInSpace(spaceId: string, paperRefId: string) {
    return this.prisma.libraryItem.findFirst({
      where: { id: paperRefId, spaceId, deletedAt: null },
      select: { id: true },
    });
  }

  async findExperimentOrRunInSpace(spaceId: string, entityId: string) {
    const [exp, run] = await Promise.all([
      this.prisma.experiment.findFirst({
        where: { id: entityId, spaceId, deletedAt: null },
        select: { id: true },
      }),
      this.prisma.experimentRun.findFirst({
        where: { id: entityId, spaceId, deletedAt: null },
        select: { id: true, experimentId: true, isFrozen: true },
      }),
    ]);
    if (run) return { kind: 'run' as const, run };
    if (exp) return { kind: 'experiment' as const, exp };
    return null;
  }

  async hasFrozenRunsInExperiment(spaceId: string, experimentId: string) {
    const cnt = await this.prisma.experimentRun.count({
      where: { spaceId, experimentId, isFrozen: true },
    });
    return cnt > 0;
  }

  findWorkItemInProject(spaceId: string, workItemId: string) {
    return this.prisma.workItem
      .findFirst({
        where: { id: workItemId, spaceId, deletedAt: null },
        select: {
          id: true,
          title: true,
          identifier: true,
          priority: true,
          state: { select: { group: true } },
        },
      })
      .then((item) =>
        item ? { ...item, completed: item.state.group === 'completed' } : null,
      );
  }

  listProjectWorkItems(spaceId: string, search?: string) {
    const cleanSearch = search?.trim();
    return this.prisma.workItem
      .findMany({
        where: {
          spaceId,
          deletedAt: null,
          archivedAt: null,
          ...(cleanSearch
            ? {
                OR: [
                  { title: { contains: cleanSearch, mode: 'insensitive' } },
                  {
                    identifier: { contains: cleanSearch, mode: 'insensitive' },
                  },
                ],
              }
            : {}),
        },
        select: {
          id: true,
          title: true,
          identifier: true,
          priority: true,
          state: { select: { group: true } },
        },
        orderBy: { updatedAt: 'desc' },
        take: 50,
      })
      .then((items) =>
        items.map((item) => ({
          ...item,
          completed: item.state?.group === 'completed',
        })),
      );
  }

  async listWorkItemLinks(params: {
    projectId: string;
    workItemId?: string;
    entityId?: string;
  }) {
    const links = await this.prisma.workItemEntityLink.findMany({
      where: {
        entityType: 'experiment',
        workItem: { spaceId: params.projectId, deletedAt: null },
        ...(params.workItemId ? { workItemId: params.workItemId } : {}),
        ...(params.entityId ? { entityId: params.entityId } : {}),
      },
      include: {
        workItem: {
          select: {
            id: true,
            title: true,
            identifier: true,
            priority: true,
            state: { select: { group: true } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (links.length === 0) return [];
    const entityIds = Array.from(new Set(links.map((l) => l.entityId)));
    const [runs, experiments] = await Promise.all([
      this.prisma.experimentRun.findMany({
        where: {
          spaceId: params.projectId,
          id: { in: entityIds },
          deletedAt: null,
        },
        select: {
          id: true,
          name: true,
          status: true,
          summaryMetrics: true,
          experimentId: true,
          experiment: { select: { code: true, name: true } },
        },
      }),
      this.prisma.experiment.findMany({
        where: {
          spaceId: params.projectId,
          id: { in: entityIds },
          deletedAt: null,
        },
        select: { id: true, code: true, name: true },
      }),
    ]);
    const runById = new Map(runs.map((r) => [r.id, r]));
    const expById = new Map(experiments.map((e) => [e.id, e]));

    return links.map((link) => ({
      ...link,
      workItem: {
        ...link.workItem,
        completed: link.workItem.state.group === 'completed',
      },
      linkedRun: runById.get(link.entityId) ?? null,
      linkedExperiment: expById.get(link.entityId) ?? null,
    }));
  }

  upsertWorkItemLink(input: {
    workItemId: string;
    entityId: string;
    title: string;
    metadata: Prisma.InputJsonObject;
  }) {
    return this.prisma.workItemEntityLink.upsert({
      where: {
        workItemId_entityType_entityId: {
          workItemId: input.workItemId,
          entityType: 'experiment',
          entityId: input.entityId,
        },
      },
      create: {
        workItemId: input.workItemId,
        entityType: 'experiment',
        entityId: input.entityId,
        description: input.title,
        metadata: input.metadata,
      },
      update: {
        description: input.title,
        metadata: input.metadata,
      },
    });
  }

  deleteWorkItemLink(workItemId: string, entityId: string) {
    return this.prisma.workItemEntityLink.deleteMany({
      where: {
        workItemId,
        entityType: 'experiment',
        entityId,
      },
    });
  }
}
