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
      this.prisma.experimentManuscriptSync.findMany({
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
      manuscriptSyncCount: syncs.length,
      affectedPaths: Array.from(new Set(syncs.map((s) => s.targetPath))),
    };
  }

  findWorkItemInProject(projectId: string, workItemId: string) {
    return this.prisma.workItem.findFirst({
      where: { id: workItemId, projectId, deletedAt: null },
      select: {
        id: true,
        title: true,
        identifier: true,
        priority: true,
        completed: true,
      },
    });
  }

  listProjectWorkItems(projectId: string, search?: string) {
    return this.prisma.workItem.findMany({
      where: {
        projectId,
        deletedAt: null,
        archivedAt: null,
        ...(search ? { title: { contains: search, mode: 'insensitive' } } : {}),
      },
      select: {
        id: true,
        title: true,
        identifier: true,
        priority: true,
        completed: true,
      },
      orderBy: { updatedAt: 'desc' },
      take: 50,
    });
  }

  async listWorkItemLinks(params: {
    projectId: string;
    workItemId?: string;
    entityId?: string;
  }) {
    const links = await this.prisma.workItemEntityLink.findMany({
      where: {
        entityType: 'experiment',
        workItem: { projectId: params.projectId, deletedAt: null },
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
            completed: true,
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (links.length === 0) return [];
    const entityIds = Array.from(new Set(links.map((l) => l.entityId)));
    const runs = await this.prisma.experimentRun.findMany({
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
    });
    const runById = new Map(runs.map((r) => [r.id, r]));

    return links.map((link) => ({
      ...link,
      linkedRun: runById.get(link.entityId) ?? null,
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
