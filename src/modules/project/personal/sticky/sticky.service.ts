import {
  Injectable,
  NotFoundException,
  ForbiddenException,
  ConflictException,
  UnprocessableEntityException,
  Optional,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { StickyRepository, StickyWithUser } from './sticky.repository';
import { CreateStickyDto, UpdateStickyDto } from './dto/sticky.dto';
import { RedisCacheService } from '@/core';
import { STICKY_REDIS_KEYS } from './constants/redis-keys.constant';
import { PrismaService } from '@/core';
import {
  getNextStickyColor,
  isStickyContentEmpty,
  normalizeStickyColor,
  sanitizeStickyHtml,
  uuidv7,
} from './utils/sticky.utils';

@Injectable()
export class StickyService {
  private readonly logger = new Logger(StickyService.name);

  constructor(
    private readonly stickyRepo: StickyRepository,
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: RedisCacheService,
  ) {}

  private async invalidateStickyCache(userId: string) {
    if (!this.cache) return;
    try {
      await this.cache.del(STICKY_REDIS_KEYS.userStickies(userId));
    } catch (err) {
      this.logger.warn(`Failed to invalidate sticky cache: ${String(err)}`);
    }
  }

  private formatSticky<T extends { positionX: number; positionY: number }>(
    stickyRecord: T,
  ): T & { position: { x: number; y: number } };
  private formatSticky<T extends { positionX: number; positionY: number }>(
    stickyRecord: null | undefined,
  ): null;
  private formatSticky<T extends { positionX: number; positionY: number }>(
    stickyRecord: T | null | undefined,
  ): (T & { position: { x: number; y: number } }) | null {
    if (!stickyRecord) return null;
    return {
      ...stickyRecord,
      position: { x: stickyRecord.positionX, y: stickyRecord.positionY },
    };
  }

  async getStickies(userId: string, search?: string) {
    if (search && search.trim()) {
      const stickies = await this.stickyRepo.findStickiesByUserId(
        userId,
        search,
      );
      return {
        stickies: stickies.map((sticky) => this.formatSticky(sticky)),
      };
    }

    const cacheKey = STICKY_REDIS_KEYS.userStickies(userId);
    return this.getStickiesWithCache(cacheKey, async () => {
      return this.stickyRepo.findStickiesByUserId(userId);
    });
  }

  private async getStickiesWithCache(
    cacheKey: string,
    fetcher: () => Promise<StickyWithUser[]>,
  ) {
    type FormattedSticky = StickyWithUser & {
      position: { x: number; y: number };
    };
    if (this.cache) {
      const cached = await this.cache.get<{ stickies: FormattedSticky[] }>(
        cacheKey,
      );
      if (cached) return cached;
    }

    const stickies = await fetcher();
    const result = {
      stickies: stickies.map((sticky) => this.formatSticky(sticky)),
    };

    if (this.cache) {
      await this.cache.set(cacheKey, result, 1800);
    }

    return result;
  }

  async getStickyById(stickyId: string, userId: string) {
    const existingSticky = await this.stickyRepo.findStickyById(stickyId);
    if (!existingSticky) {
      throw new NotFoundException('Sticky not found');
    }

    if (existingSticky.userId !== userId) {
      throw new ForbiddenException('You can only access your own sticky notes');
    }

    return { sticky: this.formatSticky(existingSticky) };
  }

  async createSticky(userId: string, dto: CreateStickyDto) {
    if (dto.id && typeof this.prisma.sticky?.findUnique === 'function') {
      const existingById = await this.prisma.sticky.findUnique({
        where: { id: dto.id },
        select: { userId: true },
      });
      if (existingById) {
        if (existingById.userId !== userId) {
          throw new ForbiddenException(
            'Sticky ID already belongs to another user',
          );
        }
        throw new ConflictException(
          'A sticky note with this ID already exists',
        );
      }
    }

    const order =
      typeof this.prisma.sticky?.aggregate === 'function'
        ? ((
            await this.prisma.sticky.aggregate({
              where: { userId, deletedAt: null },
              _max: { order: true },
            })
          )._max?.order ?? -1) + 1
        : await this.stickyRepo.countStickiesByUserId(userId);

    // 1. Authoritative Server Check: Find the latest note
    const latestSticky = await this.prisma.sticky.findFirst({
      where: {
        userId,
        deletedAt: null,
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, content: true, color: true },
    });

    // 2. Reject creating a new note if the latest one is still blank
    if (
      latestSticky &&
      isStickyContentEmpty(latestSticky.title, latestSticky.content)
    ) {
      throw new UnprocessableEntityException(
        'Please add content to your existing draft note before creating a new one',
      );
    }

    // 3. Authoritative Color Rotation: If client didn't supply color, auto-rotate based on latest note
    const resolvedColor = dto.color
      ? normalizeStickyColor(dto.color)
      : getNextStickyColor(latestSticky?.color);

    // 4. Server-side HTML Sanitization against Stored XSS
    const sanitizedContent = sanitizeStickyHtml(dto.content || '<p></p>');

    const sticky = await this.stickyRepo.createSticky({
      id: dto.id ?? uuidv7(),
      title: dto.title ? dto.title.trim() : '',
      content: sanitizedContent,
      color: resolvedColor,
      positionX: dto.position?.x ?? 0,
      positionY: dto.position?.y ?? 0,
      order,
      userId,
    });

    await this.invalidateStickyCache(userId);

    return { sticky: this.formatSticky(sticky) };
  }

  async updateSticky(stickyId: string, userId: string, dto: UpdateStickyDto) {
    const existingSticky = await this.stickyRepo.findStickyById(stickyId);
    if (!existingSticky) {
      throw new NotFoundException('Sticky not found');
    }

    if (existingSticky.userId !== userId) {
      throw new ForbiddenException('You can only update your own sticky notes');
    }

    const updateData: Prisma.StickyUpdateInput = {};
    if (dto.title !== undefined) updateData.title = dto.title.trim();
    if (dto.content !== undefined) {
      updateData.content = sanitizeStickyHtml(dto.content);
    }
    if (dto.color !== undefined) {
      updateData.color = normalizeStickyColor(dto.color);
    }
    if (dto.position) {
      updateData.positionX = dto.position.x;
      updateData.positionY = dto.position.y;
    }

    const updated = await this.stickyRepo.updateSticky(stickyId, updateData);

    await this.invalidateStickyCache(userId);

    return { sticky: this.formatSticky(updated) };
  }

  async deleteSticky(stickyId: string, userId: string) {
    const existingSticky = await this.stickyRepo.findStickyById(stickyId);
    if (!existingSticky) {
      throw new NotFoundException('Sticky not found');
    }

    if (existingSticky.userId !== userId) {
      throw new ForbiddenException('You can only delete your own sticky notes');
    }

    await this.stickyRepo.deleteSticky(stickyId);

    await this.invalidateStickyCache(userId);

    return { success: true, message: 'Sticky deleted successfully' };
  }

  async reorderStickies(stickyIds: string[], userId: string) {
    if (!stickyIds || stickyIds.length === 0) {
      return { success: true, count: 0 };
    }

    const uniqueIds = Array.from(new Set(stickyIds));
    const stickies = await this.stickyRepo.findStickiesByIds(uniqueIds);

    for (const sticky of stickies) {
      if (sticky.userId !== userId) {
        throw new ForbiddenException(
          'You can only reorder your own sticky notes',
        );
      }
    }

    if (stickies.length !== uniqueIds.length) {
      throw new NotFoundException('One or more sticky notes were not found');
    }

    const reordered = await this.stickyRepo.reorderStickies(uniqueIds);

    await this.invalidateStickyCache(userId);

    return {
      success: true,
      count: reordered.length,
      stickies: reordered.map((s) => this.formatSticky(s)),
    };
  }
}
