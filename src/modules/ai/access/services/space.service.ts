import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessRepository } from '../access.repository';
import { assertPersonalSpaceOwnership } from '../domain/access.policy';
import { isValidUuid, normalizeSpaceId } from '../domain/scope.mapper';
import type {
  ChatOwnershipRecord,
  ResolvedPageScope,
  ResolvedSpaceScope,
} from '../types/access.type';

@Injectable()
export class SpaceAccessService {
  constructor(private readonly repo: AccessRepository) {}

  async resolveSpace(
    userId: string,
    rawSpaceId?: string | null,
  ): Promise<ResolvedSpaceScope> {
    const cleanSpaceId = normalizeSpaceId(rawSpaceId);
    if (!cleanSpaceId) {
      const personalSpace = await this.repo.ensurePersonalSpace(userId);
      return {
        spaceId: personalSpace.id,
        spaceType: 'personal',
        projectId: null,
        projectRole: null,
      };
    }

    const space = await this.repo.findSpaceById(cleanSpaceId);
    if (space) {
      if (space.type === 'personal') {
        assertPersonalSpaceOwnership(space, userId);
        return {
          spaceId: space.id,
          spaceType: 'personal',
          projectId: null,
          projectRole: null,
        };
      }
      if (space.projectId) {
        const project = await this.repo.findAccessibleProject(
          space.projectId,
          userId,
        );
        if (!project) {
          throw new ForbiddenException(
            'You do not have access to this project',
          );
        }
        return {
          spaceId: space.id,
          spaceType: 'project',
          projectId: project.id,
          projectRole: project.role,
        };
      }
    }

    throw new ForbiddenException(
      'The requested Space does not exist or is inaccessible',
    );
  }

  async resolvePageScope(
    userId: string,
    pageId: string,
    fallbackSpaceId?: string | null,
  ): Promise<ResolvedPageScope> {
    const record = await this.repo.findPageOrDoc(pageId);
    if (this.repo.hasPageLookup() && !record) {
      throw new NotFoundException('Page not found');
    }

    const canonicalPageId = record?.canonicalPageId || pageId;
    const rawSpaceId = record?.spaceId ?? fallbackSpaceId;
    const resolvedSpace = await this.resolveSpace(userId, rawSpaceId);

    return {
      canonicalPageId,
      spaceId: resolvedSpace.spaceId,
      spaceType: resolvedSpace.spaceType,
      projectId: resolvedSpace.projectId,
      projectRole: resolvedSpace.projectRole ?? null,
      titleHint: record?.titleHint ?? null,
    };
  }

  async verifyChatOwnership(
    userId: string,
    chatId?: string,
    expectedSpace?: string | { spaceId: string },
  ): Promise<ChatOwnershipRecord | null> {
    if (!chatId || !isValidUuid(chatId)) return null;
    const chat = await this.repo.findChatOwnership(chatId);
    if (!chat) return null;
    if (chat.createdById !== userId) {
      throw new ForbiddenException(
        'You do not have access to this chat session',
      );
    }
    const resolvedSpaceId =
      typeof expectedSpace === 'string'
        ? expectedSpace
        : expectedSpace?.spaceId;
    if (resolvedSpaceId && chat.spaceId !== resolvedSpaceId) {
      throw new ForbiddenException(
        'Chat session does not belong to the target space',
      );
    }
    return chat;
  }

  async hasSpaceOrProjectAccess(
    userId: string,
    spaceOrProjectId?: string | null,
  ): Promise<boolean> {
    if (!spaceOrProjectId) {
      return true;
    }

    const space = await this.repo.findSpaceById(spaceOrProjectId);
    if (space) {
      if (space.type === 'personal') {
        return !space.ownerUserId || space.ownerUserId === userId;
      }
      if (space.projectId) {
        const byProject = await this.repo.findAccessibleProject(
          space.projectId,
          userId,
        );
        if (byProject) return true;
        return this.repo.isProjectMember(space.projectId, userId);
      }
    }

    return false;
  }
}
