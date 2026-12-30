import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service';
import { isUuid } from '../utils/uuid.util';
import type { SpaceContext } from './space.types';

export interface CanonicalPersonalSpace {
  id: string;
  type: 'personal';
  ownerUserId: string;
}

/**
 * Canonical seam for user-owned space identity.
 * Callers may know a user; persisted resources must know the returned space.
 */
@Injectable()
export class SpaceScopeService {
  constructor(private readonly prisma: PrismaService) {}

  async ensurePersonalSpace(userId: string): Promise<CanonicalPersonalSpace> {
    const space = await this.prisma.space.upsert({
      where: { id: userId },
      create: { id: userId, type: 'personal', ownerUserId: userId },
      update: {},
      select: { id: true, type: true, ownerUserId: true },
    });
    if (!space.ownerUserId) {
      throw new Error('Personal space is missing its owner');
    }
    return {
      id: space.id,
      type: 'personal',
      ownerUserId: space.ownerUserId,
    };
  }

  async resolvePersonalSpaceId(userId: string): Promise<string> {
    const space = await this.ensurePersonalSpace(userId);
    return space.id;
  }

  async resolveContext(spaceId: string, userId: string): Promise<SpaceContext> {
    const requestedSpaceId = spaceId.trim();
    if (!requestedSpaceId) {
      throw new BadRequestException({
        code: 'SPACE_ID_REQUIRED',
        message: 'Space ID is required',
      });
    }

    if (!isUuid(requestedSpaceId)) {
      throw new BadRequestException({
        code: 'INVALID_SPACE_ID',
        message: 'Space ID must be a canonical UUID',
      });
    }

    let space = await this.prisma.space.findUnique({
      where: { id: requestedSpaceId },
      select: { id: true, type: true, projectId: true, ownerUserId: true },
    });
    if (
      !space &&
      requestedSpaceId.toLowerCase() === userId.trim().toLowerCase()
    ) {
      const ensured = await this.ensurePersonalSpace(userId);
      space = {
        id: ensured.id,
        type: ensured.type,
        projectId: null,
        ownerUserId: ensured.ownerUserId,
      };
    }
    if (!space) {
      throw new NotFoundException({
        code: 'SPACE_NOT_FOUND',
        message: 'Space not found',
      });
    }
    if (space.type === 'personal' && space.ownerUserId !== userId) {
      throw new ForbiddenException({
        code: 'PERSONAL_SPACE_FORBIDDEN',
        message: 'Personal space access denied',
      });
    }
    return {
      spaceId: space.id,
      spaceType: space.type,
      ...(space.projectId ? { projectId: space.projectId } : {}),
    };
  }

  /** Resolve the space owning an entity when an endpoint has no space segment. */
  async resolveWorkItemContext(
    workItemId: string,
    userId: string,
  ): Promise<SpaceContext | null> {
    if (!isUuid(workItemId)) return null;
    const workItem = await this.prisma.workItem.findUnique({
      where: { id: workItemId },
      select: { spaceId: true },
    });
    return workItem ? this.resolveContext(workItem.spaceId, userId) : null;
  }
}
