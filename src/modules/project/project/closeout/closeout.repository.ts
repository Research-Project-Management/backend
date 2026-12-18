import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type { UpdateProjectCloseoutDto } from './dto/closeout.dto';

@Injectable()
export class CloseoutRepository {
  constructor(private readonly prisma: PrismaService) {}

  find(projectId: string) {
    return this.prisma.projectClosure.findUnique({ where: { projectId } });
  }

  findProject(projectId: string) {
    return this.prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        state: { select: { id: true, name: true, group: true } },
      },
    });
  }

  async save(
    projectId: string,
    actorId: string,
    input: UpdateProjectCloseoutDto,
  ) {
    const deliverables = input.deliverables ?? [];
    const existing = await this.find(projectId);
    const reopening = input.complete === false && Boolean(existing?.closedAt);
    return this.prisma.projectClosure.upsert({
      where: { projectId },
      create: {
        projectId,
        summary: input.summary.trim(),
        outcomes: input.outcomes.trim(),
        deliverables,
        closedAt: input.complete ? new Date() : null,
        closedById: input.complete ? actorId : null,
      },
      update: {
        summary: input.summary.trim(),
        outcomes: input.outcomes.trim(),
        deliverables,
        ...(input.complete === true
          ? { closedAt: new Date(), closedById: actorId, reopenedAt: null }
          : input.complete === false
            ? {
                closedAt: null,
                closedById: null,
                ...(reopening && { reopenedAt: new Date() }),
              }
            : {}),
      },
    });
  }
}
