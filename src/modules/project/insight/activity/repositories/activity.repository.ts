import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { isUUID } from 'class-validator';
import { DomainActivityEvent } from '../events/activity.events';
import { EntityType, ActivityEvent, Prisma } from '@prisma/client';
import {
  ActivityEventWithActor,
  ACTOR_MINIMAL_SELECT,
} from '../types/activity.types';

type RawActivityEventWithActor = Prisma.ActivityEventGetPayload<{
  include: {
    actor: { select: typeof ACTOR_MINIMAL_SELECT };
    space: {
      select: {
        id: true;
        project: { select: { id: true; name: true } };
      };
    };
  };
}>;

function mapActivityEvent(
  event: RawActivityEventWithActor,
): ActivityEventWithActor {
  if (!event) return event;
  const actor = event.actor
    ? {
        id: event.actor.id,
        email: event.actor.email,
        name: event.actor.profile?.name ?? 'User',
        avatar: event.actor.profile?.avatar ?? null,
      }
    : null;
  return {
    ...event,
    actor,
  };
}

@Injectable()
export class ActivityRepository {
  constructor(private readonly prisma: PrismaService) {}

  async hasProjectAccess(projectId: string, userId: string): Promise<boolean> {
    if (!isUUID(projectId) || !isUUID(userId)) return false;
    const project = await this.prisma.project.findFirst({
      where: {
        id: projectId,
        deletedAt: null,
        OR: [{ createdById: userId }, { members: { some: { userId } } }],
      },
      select: { id: true },
    });
    return Boolean(project);
  }

  async findUserProjectIds(userId: string): Promise<string[]> {
    const [memberships, owned] = await Promise.all([
      this.prisma.projectMember.findMany({
        where: { userId, project: { deletedAt: null } },
        select: { projectId: true },
      }),
      this.prisma.project.findMany({
        where: { createdById: userId, deletedAt: null },
        select: { id: true },
      }),
    ]);
    return Array.from(
      new Set([
        ...memberships.map((m) => m.projectId),
        ...owned.map((p) => p.id),
      ]),
    );
  }

  async create(event: DomainActivityEvent): Promise<ActivityEvent> {
    const effectiveSpaceId = event.spaceId ?? undefined;

    return this.prisma.activityEvent.create({
      data: {
        entityType: event.entityType,
        entityId: event.entityId,
        verb: event.verb,
        field: event.field,
        oldValue: event.oldValue,
        newValue: event.newValue,
        oldIdentifier: event.oldIdentifier,
        newIdentifier: event.newIdentifier,
        actorId: event.actorId,
        ...(effectiveSpaceId ? { spaceId: effectiveSpaceId } : {}),
      },
    });
  }

  async findProjectFeed(
    spaceId: string,
    options?: {
      entityType?: EntityType;
      entityTypes?: EntityType[];
      actorId?: string;
      actorIds?: string[];
      from?: string;
      to?: string;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ items: ActivityEventWithActor[]; total: number }> {
    if (!isUUID(spaceId)) return { items: [], total: 0 };

    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));
    const offset = Math.max(0, options?.offset ?? 0);

    const where: Prisma.ActivityEventWhereInput = { spaceId };
    if (options?.entityTypes?.length) {
      where.entityType = { in: options.entityTypes };
    } else if (options?.entityType) {
      where.entityType = options.entityType;
    }
    if (options?.actorIds?.length) {
      const validActorIds = options.actorIds.filter((id) => isUUID(id));
      if (validActorIds.length > 0) {
        where.actorId = { in: validActorIds };
      }
    } else if (options?.actorId && isUUID(options.actorId)) {
      where.actorId = options.actorId;
    }
    if (options?.from || options?.to) {
      const createdAtFilter: Prisma.DateTimeFilter = {};
      if (options.from) {
        const parsedFrom = new Date(options.from);
        if (!Number.isNaN(parsedFrom.getTime())) {
          createdAtFilter.gte = parsedFrom;
        }
      }
      if (options.to) {
        const rawTo = options.to.trim();
        const parsedTo = /^\d{4}-\d{2}-\d{2}$/.test(rawTo)
          ? new Date(`${rawTo}T23:59:59.999Z`)
          : new Date(rawTo);
        if (!Number.isNaN(parsedTo.getTime())) {
          createdAtFilter.lte = parsedTo;
        }
      }
      if (createdAtFilter.gte || createdAtFilter.lte) {
        where.createdAt = createdAtFilter;
      }
    }

    const [items, total] = await Promise.all([
      this.prisma.activityEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          actor: { select: ACTOR_MINIMAL_SELECT },
          space: {
            select: {
              id: true,
              project: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.activityEvent.count({ where }),
    ]);

    return { items: items.map(mapActivityEvent), total };
  }

  async findUserFeed(
    userId: string,
    options?: {
      projectId?: string;
      entityType?: EntityType;
      limit?: number;
      offset?: number;
    },
  ): Promise<{ items: ActivityEventWithActor[]; total: number }> {
    if (options?.projectId && isUUID(options.projectId)) {
      return this.findProjectFeed(options.projectId, options);
    }
    if (!isUUID(userId)) return { items: [], total: 0 };

    const limit = Math.min(100, Math.max(1, options?.limit ?? 50));
    const offset = Math.max(0, options?.offset ?? 0);

    const where: Prisma.ActivityEventWhereInput = {
      OR: [
        { actorId: userId, spaceId: null },
        { actorId: userId, spaceId: userId },
        {
          space: {
            project: {
              deletedAt: null,
              OR: [{ createdById: userId }, { members: { some: { userId } } }],
            },
          },
        },
        {
          space: {
            type: 'personal',
            ownerUserId: userId,
          },
        },
      ],
    };
    if (options?.entityType) {
      where.entityType = options.entityType;
    }

    const [items, total] = await Promise.all([
      this.prisma.activityEvent.findMany({
        where,
        orderBy: { createdAt: 'desc' },
        take: limit,
        skip: offset,
        include: {
          actor: { select: ACTOR_MINIMAL_SELECT },
          space: {
            select: {
              id: true,
              project: { select: { id: true, name: true } },
            },
          },
        },
      }),
      this.prisma.activityEvent.count({ where }),
    ]);

    return { items: items.map(mapActivityEvent), total };
  }

  async findEntityFeed(
    entityType: EntityType,
    entityId: string,
    limit = 50,
  ): Promise<ActivityEventWithActor[]> {
    if (!isUUID(entityId)) return [];
    const items = await this.prisma.activityEvent.findMany({
      where: {
        entityType,
        entityId,
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
      include: {
        actor: { select: ACTOR_MINIMAL_SELECT },
        space: {
          select: {
            id: true,
            project: { select: { id: true, name: true } },
          },
        },
      },
    });
    return items.map(mapActivityEvent);
  }

  async findRecentByActor(
    actorId: string,
    limit = 50,
  ): Promise<ActivityEvent[]> {
    if (!isUUID(actorId)) return [];
    return this.prisma.activityEvent.findMany({
      where: { actorId },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }

  /**
   * Batch-resolve titles for recent entities (work_item / paper / page).
   * Returns a Map<"type:id", title>.
   */
  async findEntitiesTitleMap(
    workItemIds: string[],
    paperIds: string[],
    pageIds: string[],
    fileIds: string[] = [],
    projectIds: string[] = [],
    experimentIds: string[] = [],
  ): Promise<{
    titleMap: Map<string, string>;
    projectMap: Map<
      string,
      { id: string; spaceId: string; name: string; identifier: string | null }
    >;
  }> {
    const validWorkItemIds = workItemIds.filter((id) => isUUID(id));
    const validPaperIds = paperIds.filter((id) => isUUID(id));
    const validPageIds = pageIds.filter((id) => isUUID(id));
    const validFileIds = fileIds.filter((id) => isUUID(id));
    const validProjectIds = projectIds.filter((id) => isUUID(id));
    const validExperimentIds = experimentIds.filter((id) => isUUID(id));

    const [
      workItems,
      papers,
      pages,
      files,
      projects,
      experiments,
      experimentRuns,
    ] = await Promise.all([
      validWorkItemIds.length
        ? this.prisma.workItem.findMany({
            where: { id: { in: validWorkItemIds }, deletedAt: null },
            select: { id: true, title: true },
          })
        : [],
      validPaperIds.length
        ? this.prisma.libraryItem.findMany({
            where: { id: { in: validPaperIds }, deletedAt: null },
            select: { id: true, title: true },
          })
        : [],
      validPageIds.length
        ? this.prisma.pageDoc.findMany({
            where: { id: { in: validPageIds }, deletedAt: null },
            select: {
              id: true,
              lastKnownPath: true,
              node: { select: { path: true } },
            },
          })
        : [],
      validFileIds.length
        ? this.prisma.fileNode.findMany({
            where: { id: { in: validFileIds }, deletedAt: null },
            select: { id: true, filename: true },
          })
        : [],
      validProjectIds.length
        ? this.prisma.project.findMany({
            where: { id: { in: validProjectIds }, deletedAt: null },
            select: {
              id: true,
              name: true,
              identifier: true,
              space: { select: { id: true } },
            },
          })
        : [],
      validExperimentIds.length
        ? this.prisma.experiment.findMany({
            where: { id: { in: validExperimentIds }, deletedAt: null },
            select: { id: true, code: true, name: true },
          })
        : [],
      validExperimentIds.length
        ? this.prisma.experimentRun.findMany({
            where: { id: { in: validExperimentIds }, deletedAt: null },
            select: { id: true, name: true },
          })
        : [],
    ]);

    const titleMap = new Map<string, string>();
    workItems.forEach((t) => {
      titleMap.set(`work_item:${t.id}`, t.title);
    });
    papers.forEach((p) => titleMap.set(`paper:${p.id}`, p.title));
    pages.forEach((pg) =>
      titleMap.set(
        `page:${pg.id}`,
        pg.node?.path || pg.lastKnownPath || 'Page',
      ),
    );
    files.forEach((f) => titleMap.set(`file:${f.id}`, f.filename));
    projects.forEach((prj) => titleMap.set(`project:${prj.id}`, prj.name));
    experiments.forEach((exp) =>
      titleMap.set(`experiment:${exp.id}`, `${exp.code} · ${exp.name}`),
    );
    experimentRuns.forEach((run) =>
      titleMap.set(`experiment:${run.id}`, run.name),
    );

    const projectMap = new Map<
      string,
      { id: string; spaceId: string; name: string; identifier: string | null }
    >();
    projects.forEach((prj) => {
      if (!prj.space) return;
      projectMap.set(prj.id, {
        id: prj.id,
        spaceId: prj.space.id,
        name: prj.name,
        identifier: prj.identifier,
      });
    });

    return { titleMap, projectMap };
  }

  async findWorkItemWithProject(workItemId: string) {
    const item = await this.prisma.workItem.findFirst({
      where: { id: workItemId, deletedAt: null },
      select: {
        id: true,
        title: true,
        spaceId: true,
        stateId: true,
        state: { select: { group: true } },
        createdAt: true,
        updatedAt: true,
        space: {
          select: {
            id: true,
            workItemStates: true,
            project: {
              select: {
                id: true,
                name: true,
              },
            },
          },
        },
      },
    });
    if (!item) return null;
    return {
      id: item.id,
      title: item.title,
      spaceId: item.spaceId,
      stateId: item.stateId,
      columnId: item.stateId,
      completed: item.state.group === 'completed',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
      project: item.space?.project
        ? {
            id: item.space.project.id,
            name: item.space.project.name,
            states: item.space.workItemStates,
          }
        : item.space
          ? {
              id: item.space.id,
              name: 'Personal',
              states: item.space.workItemStates,
            }
          : null,
    };
  }

  async findWorkItemComments(workItemId: string, sort: 'asc' | 'desc' = 'asc') {
    const comments = await this.prisma.workItemComment.findMany({
      where: { workItemId },
      orderBy: { createdAt: sort },
      include: {
        createdBy: { select: ACTOR_MINIMAL_SELECT },
      },
    });
    return comments.map((c) => ({
      ...c,
      authorId: c.createdById,
      author: c.createdBy
        ? {
            id: c.createdBy.id,
            email: c.createdBy.email,
            name: c.createdBy.profile?.name ?? 'User',
            avatar: c.createdBy.profile?.avatar ?? null,
          }
        : null,
    }));
  }

  async findWorkItemActivityEvents(
    workItemId: string,
    sort: 'asc' | 'desc' = 'asc',
  ) {
    const items = await this.prisma.activityEvent.findMany({
      where: {
        entityType: EntityType.work_item,
        entityId: workItemId,
      },
      orderBy: { createdAt: sort },
      include: {
        actor: { select: ACTOR_MINIMAL_SELECT },
        space: {
          select: {
            id: true,
            project: { select: { id: true, name: true } },
          },
        },
      },
    });
    return items.map(mapActivityEvent);
  }
}
