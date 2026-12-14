import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '@/core';

const PERSONAL_ALIASES = new Set(['personal', 'user', 'me']);
const READ_ONLY_ROLES: ReadonlySet<string> = new Set(['reviewer', 'viewer']);

@Injectable()
export class ExperimentsAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async resolveSpaceAccess(
    userId: string,
    rawSpaceId: string,
    action: 'read' | 'write',
  ): Promise<string> {
    const normalized = rawSpaceId.trim();
    if (
      PERSONAL_ALIASES.has(normalized.toLowerCase()) ||
      normalized === userId
    ) {
      const space = await this.prisma.space.upsert({
        where: { id: userId },
        create: { id: userId, type: 'personal', ownerUserId: userId },
        update: {},
        select: { id: true, ownerUserId: true },
      });
      if (space.ownerUserId && space.ownerUserId !== userId) {
        throw new ForbiddenException(
          'You do not have access to this personal space',
        );
      }
      return space.id;
    }

    const space = await this.prisma.space.findFirst({
      where: { OR: [{ id: normalized }, { projectId: normalized }] },
      select: { id: true, type: true, ownerUserId: true, projectId: true },
    });

    if (!space) throw new NotFoundException(`Space ${rawSpaceId} not found`);

    if (space.type === 'personal') {
      if (space.ownerUserId !== userId) {
        throw new ForbiddenException(
          'You do not have access to this personal space',
        );
      }
      return space.id;
    }

    if (!space.projectId) throw new ForbiddenException('Invalid project space');

    const member = await this.prisma.projectMember.findFirst({
      where: {
        projectId: space.projectId,
        userId,
        project: { deletedAt: null },
      },
      select: { role: true },
    });

    if (!member)
      throw new ForbiddenException('You are not a member of this project');
    if (action === 'write' && READ_ONLY_ROLES.has(member.role)) {
      throw new ForbiddenException('Viewers cannot modify experiments');
    }

    return space.id;
  }

  async assertSpaceAccess(
    userId: string,
    spaceId: string,
    action: 'read' | 'write',
  ): Promise<void> {
    await this.resolveSpaceAccess(userId, spaceId, action);
  }
}
