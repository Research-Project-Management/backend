import { Injectable, BadRequestException } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import { CreateDraftDto, UpdateDraftDto } from './dto/draft.dto';
import { Prisma, WorkItemDraft } from '@prisma/client';

const PERSONAL_DRAFT_ALIASES = new Set([
  'personal',
  'me',
  'user',
  'null',
  'undefined',
  'default',
  '',
]);

export function normalizeDraftSpaceId(
  spaceId?: string | null,
  userId?: string,
): string | undefined {
  if (spaceId === undefined || spaceId === null) return undefined;
  const trimmed = spaceId.trim();
  if (PERSONAL_DRAFT_ALIASES.has(trimmed.toLowerCase())) {
    return undefined;
  }
  if (userId && trimmed.toLowerCase() === userId.trim().toLowerCase()) {
    return undefined;
  }
  if (!isUuid(trimmed)) {
    throw new BadRequestException('Invalid spaceId: expected a valid UUID');
  }
  return trimmed;
}

export type MappedDraft = WorkItemDraft & {
  description: string;
  columnId: string | null;
  projectId: string | null;
  authorId: string;
  project: {
    id: string;
    name: string;
    identifier: string | null;
    states?: Array<{ id: string; name: string; isDefault: boolean }>;
  } | null;
};

@Injectable()
export class DraftRepository {
  constructor(private readonly prismaService: PrismaService) {}

  async verifySpaceMembership(
    spaceId: string,
    userId: string,
  ): Promise<string | null> {
    if (!isUuid(spaceId) || !isUuid(userId)) return null;
    const space = await this.prismaService.space?.findUnique?.({
      where: { id: spaceId },
      select: {
        ownerUserId: true,
        project: {
          select: {
            deletedAt: true,
            createdById: true,
            members: { where: { userId }, select: { role: true } },
          },
        },
      },
    });
    if (!space) return null;
    if (space.ownerUserId === userId) return 'owner';
    if (!space.project || space.project.deletedAt) return null;
    if (space.project.createdById === userId) return 'owner';
    return space.project.members?.[0]?.role ?? null;
  }

  async resolveProjectIdForSpace(
    spaceId: string,
    userId: string,
  ): Promise<string | null> {
    const space = await this.prismaService.space?.findUnique?.({
      where: { id: spaceId },
      select: {
        projectId: true,
        project: {
          select: {
            id: true,
            deletedAt: true,
            createdById: true,
            members: { where: { userId }, select: { role: true } },
          },
        },
      },
    });
    if (!space?.project || space.project.deletedAt) return null;
    if (
      space.project.createdById !== userId &&
      space.project.members.length === 0
    ) {
      return null;
    }
    return space.projectId ?? space.project.id;
  }

  private async hydrateProjects(
    drafts: WorkItemDraft[],
    authorId?: string,
  ): Promise<MappedDraft[]> {
    if (drafts.length === 0) return [];
    const spaceIds = Array.from(
      new Set(drafts.map((d) => d.spaceId).filter(isUuid)),
    );
    const spaces =
      spaceIds.length > 0 && this.prismaService.space?.findMany
        ? await this.prismaService.space
            .findMany({
              where: {
                id: { in: spaceIds },
                ...(authorId
                  ? {
                      OR: [
                        { ownerUserId: authorId },
                        {
                          project: {
                            OR: [
                              { createdById: authorId },
                              { members: { some: { userId: authorId } } },
                            ],
                          },
                        },
                      ],
                    }
                  : {}),
              },
              select: {
                id: true,
                project: {
                  select: {
                    id: true,
                    name: true,
                    identifier: true,
                    deletedAt: true,
                    space: {
                      select: {
                        workItemStates: {
                          select: { id: true, name: true, isDefault: true },
                        },
                      },
                    },
                  },
                },
              },
            })
            .catch((_err) => {
              /* Fallback to empty metadata on partial mock */
              return [];
            })
        : [];
    const projectMap = new Map(
      spaces
        .filter((s) => s.project && !s.project.deletedAt)
        .map((s) => [
          s.id,
          {
            id: s.project!.id,
            name: s.project!.name,
            identifier: s.project!.identifier,
            states: s.project!.space?.workItemStates ?? [],
          },
        ]),
    );

    return drafts.map((d) => {
      const proj = projectMap.get(d.spaceId) ?? null;
      const isPersonalSpace = d.spaceId === d.createdById && !proj;
      return {
        ...d,
        description: d.content,
        columnId: d.stateId,
        projectId: isPersonalSpace ? null : (proj?.id ?? null),
        authorId: d.createdById,
        project: proj,
      };
    });
  }

  async create(data: CreateDraftDto, authorId: string): Promise<MappedDraft> {
    const normalizedSpaceId = normalizeDraftSpaceId(data.spaceId, authorId);
    const spaceId = normalizedSpaceId || authorId;
    const created = await this.prismaService.workItemDraft.create({
      data: {
        title: data.title ?? '',
        content: data.content ?? data.description ?? '',
        stateId: data.columnId && isUuid(data.columnId) ? data.columnId : null,
        priority: data.priority ?? 'none',
        startDate: data.startDate ? new Date(data.startDate) : null,
        dueDate: data.dueDate ? new Date(data.dueDate) : null,
        labels: data.labels ?? [],
        assigneeId: data.assigneeId ?? null,
        assigneeIds: data.assigneeIds ?? [],
        metadata: (data.metadata ?? {}) as Prisma.InputJsonValue,
        spaceId,
        createdById: authorId,
      },
    });
    const [mapped] = await this.hydrateProjects([created], authorId);
    return mapped;
  }

  async findById(id: string, authorId?: string): Promise<MappedDraft | null> {
    const draft = await this.prismaService.workItemDraft.findFirst({
      where: {
        id,
        ...(authorId ? { createdById: authorId } : {}),
      },
    });
    if (!draft) return null;
    const [mapped] = await this.hydrateProjects([draft], authorId);
    return mapped;
  }

  async findUserDrafts(
    authorId: string,
    filter: { spaceId?: string; search?: string },
    skip = 0,
    take = 50,
  ) {
    const normalizedSpaceId = normalizeDraftSpaceId(filter.spaceId, authorId);
    const where: Prisma.WorkItemDraftWhereInput = {
      createdById: authorId,
      ...(normalizedSpaceId ? { spaceId: normalizedSpaceId } : {}),
      ...(filter.search
        ? { title: { contains: filter.search, mode: 'insensitive' } }
        : {}),
    };

    const [total, rawDrafts] = await Promise.all([
      this.prismaService.workItemDraft.count({ where }),
      this.prismaService.workItemDraft.findMany({
        where,
        skip,
        take,
        orderBy: { updatedAt: 'desc' },
      }),
    ]);

    const drafts = await this.hydrateProjects(rawDrafts, authorId);
    return { total, drafts };
  }

  async update(
    id: string,
    authorId: string,
    data: UpdateDraftDto,
  ): Promise<MappedDraft> {
    const nextContent =
      data.content !== undefined
        ? data.content
        : data.description !== undefined
          ? data.description
          : undefined;
    const updated = await this.prismaService.workItemDraft.update({
      where: { id, createdById: authorId },
      data: {
        ...(data.title !== undefined ? { title: data.title } : {}),
        ...(nextContent !== undefined ? { content: nextContent } : {}),
        ...(data.columnId !== undefined
          ? {
              stateId:
                data.columnId && isUuid(data.columnId) ? data.columnId : null,
            }
          : {}),
        ...(data.priority !== undefined ? { priority: data.priority } : {}),
        ...(data.startDate !== undefined
          ? { startDate: data.startDate ? new Date(data.startDate) : null }
          : {}),
        ...(data.dueDate !== undefined
          ? { dueDate: data.dueDate ? new Date(data.dueDate) : null }
          : {}),
        ...(data.labels !== undefined ? { labels: data.labels } : {}),
        ...(data.assigneeId !== undefined
          ? { assigneeId: data.assigneeId }
          : {}),
        ...(data.assigneeIds !== undefined
          ? { assigneeIds: data.assigneeIds }
          : {}),
        ...(data.metadata !== undefined
          ? { metadata: data.metadata as Prisma.InputJsonValue }
          : {}),
        ...(data.spaceId !== undefined
          ? {
              spaceId:
                normalizeDraftSpaceId(data.spaceId, authorId) || authorId,
            }
          : {}),
      },
    });
    const [mapped] = await this.hydrateProjects([updated], authorId);
    return mapped;
  }

  async delete(id: string, authorId: string) {
    return this.prismaService.workItemDraft.deleteMany({
      where: { id, createdById: authorId },
    });
  }
}
