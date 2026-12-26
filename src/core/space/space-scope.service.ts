import { Injectable } from '@nestjs/common';
import { PrismaService } from '../infrastructure/database/prisma.service';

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
}
