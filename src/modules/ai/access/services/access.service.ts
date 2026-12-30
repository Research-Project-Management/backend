import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { AccessRepository } from '../access.repository';
import type {
  ChatOwnershipRecord,
  ChatTurnAccess,
  ResolvedChatDocuments,
  ResolvedPageScope,
  ResolvedPaperTarget,
  ResolvedSpaceScope,
} from '../types/access.type';
import { DocumentAccessService } from './document.service';
import { SpaceAccessService } from './space.service';
import {
  isSafeResolvedExternalUrl,
  type HostLookup,
} from '../../chat/domain/url.validator';

@Injectable()
export class AccessService {
  constructor(
    private readonly spaceAccess: SpaceAccessService,
    private readonly documentAccess: DocumentAccessService,
    @Optional() private readonly repo?: AccessRepository,
    @Optional() private readonly hostLookup?: HostLookup,
  ) {}

  resolveSpace(
    userId: string,
    rawSpaceId?: string | null,
  ): Promise<ResolvedSpaceScope> {
    return this.spaceAccess.resolveSpace(userId, rawSpaceId);
  }

  resolvePageScope(
    userId: string,
    pageId: string,
    fallbackSpaceId?: string | null,
  ): Promise<ResolvedPageScope> {
    return this.spaceAccess.resolvePageScope(userId, pageId, fallbackSpaceId);
  }

  verifyChatOwnership(
    userId: string,
    chatId?: string,
    expectedSpace?: string | ResolvedSpaceScope,
  ): Promise<ChatOwnershipRecord | null> {
    return this.spaceAccess.verifyChatOwnership(userId, chatId, expectedSpace);
  }

  resolvePaperTarget(
    userId: string,
    paperOrFileId: string,
  ): Promise<ResolvedPaperTarget> {
    return this.documentAccess.resolvePaperTarget(userId, paperOrFileId);
  }

  async authorizeChatAccess(
    userId: string,
    chatId: string,
    rawSpaceId?: string | null,
  ): Promise<
    ResolvedSpaceScope & { existingChat: ChatOwnershipRecord | null }
  > {
    const scope = await this.spaceAccess.resolveSpace(userId, rawSpaceId);
    const existingChat = await this.spaceAccess.verifyChatOwnership(
      userId,
      chatId,
      scope,
    );
    return {
      ...scope,
      existingChat,
    };
  }

  async authorizeChatTurn(params: {
    userId: string;
    spaceId: string;
    spaceType: 'personal' | 'project';
    chatId?: string;
    pageId?: string;
    documentIds?: string[];
    attachedSources?: unknown;
  }): Promise<ChatTurnAccess> {
    const hasScopedDocs =
      (params.documentIds && params.documentIds.length > 0) ||
      Array.isArray(params.attachedSources);

    const [scope, rawLlmOverride, userProfile] = await Promise.all([
      params.pageId
        ? this.spaceAccess.resolvePageScope(
            params.userId,
            params.pageId,
            params.spaceId,
          )
        : this.spaceAccess.resolveSpace(params.userId, params.spaceId),
      this.repo
        ? this.repo.findUserLlmOverride(params.userId)
        : Promise.resolve(null),
      this.repo
        ? this.repo.findUserProfile(params.userId)
        : Promise.resolve(null),
    ]);

    // DNS-aware BYOK base URL check (the sync mapper check only sees hostnames)
    const baseUrl = rawLlmOverride?.base_url?.trim();
    const llmOverride =
      rawLlmOverride &&
      baseUrl &&
      !(await isSafeResolvedExternalUrl(baseUrl, {
        httpsOnly: true,
        lookup: this.hostLookup,
      }))
        ? null
        : rawLlmOverride;

    const [existingChat, resolvedDocs] = await Promise.all([
      this.spaceAccess.verifyChatOwnership(params.userId, params.chatId, scope),
      hasScopedDocs
        ? this.documentAccess.resolveChatDocuments(
            params.documentIds ?? [],
            params.attachedSources,
            {
              userId: params.userId,
              spaceId: scope.spaceId,
              isPersonalScope: scope.projectId === null,
            },
          )
        : Promise.resolve<ResolvedChatDocuments>({
            resolvedDocumentIds: [],
            enrichedSources: [],
          }),
    ]);

    if (params.spaceType !== scope.spaceType) {
      throw new BadRequestException(
        `AI space scope mismatch: expected ${scope.spaceType}, received ${params.spaceType}`,
      );
    }

    const pageScope =
      params.pageId &&
      typeof (scope as Partial<ResolvedPageScope>).canonicalPageId === 'string'
        ? (scope as ResolvedPageScope)
        : null;

    return {
      spaceId: scope.spaceId,
      spaceType: scope.spaceType,
      projectId: scope.projectId,
      canonicalPageId: pageScope?.canonicalPageId,
      titleHint: pageScope?.titleHint,
      resolvedDocumentIds: resolvedDocs.resolvedDocumentIds,
      enrichedSources: resolvedDocs.enrichedSources,
      existingChat,
      ...(llmOverride ? { llmOverride } : {}),
      ...(userProfile ? { userProfile } : {}),
    };
  }
}
