import {
  ForbiddenException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { AI_ENGINE_PORT } from './ai.constant';
import type {
  AiAuthorizedScope,
  AiAuthorizeScopeParams,
  AiGenerateParams,
  AiGenerateResult,
} from './ai.type';
import { AccessService } from './access/services/access.service';
import type { IAiEnginePort } from './engine/engine.port';
import type { EngineMessage } from './engine/types/engine.type';

@Injectable()
export class AiFacade {
  constructor(
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
    @Optional()
    private readonly accessService?: AccessService,
  ) {}

  async authorizeScope(
    params: AiAuthorizeScopeParams,
  ): Promise<AiAuthorizedScope> {
    if (!params.userId || !this.accessService) {
      throw new ForbiddenException(
        'Cannot authorize AI scope without user context and access service',
      );
    }

    const cleanPageId = params.pageId?.trim();
    const cleanSpaceId = params.spaceId?.trim();

    if (cleanPageId) {
      const pageScope = await this.accessService.resolvePageScope(
        params.userId,
        cleanPageId,
        cleanSpaceId,
      );
      return {
        spaceId: pageScope.spaceId,
        spaceType: pageScope.spaceType,
        pageId: pageScope.canonicalPageId,
      };
    }

    if (cleanSpaceId) {
      const spaceScope = await this.accessService.resolveSpace(
        params.userId,
        cleanSpaceId,
      );
      return {
        spaceId: spaceScope.spaceId,
        spaceType: spaceScope.spaceType,
        pageId: undefined,
      };
    }

    const personalSpace = await this.accessService.resolveSpace(params.userId);
    return {
      spaceId: personalSpace.spaceId,
      spaceType: personalSpace.spaceType,
      pageId: undefined,
    };
  }

  async generate(params: AiGenerateParams): Promise<AiGenerateResult> {
    const scope = params.userId
      ? await this.authorizeScope({
          userId: params.userId,
          spaceId: params.spaceId,
          pageId: params.pageId,
        })
      : {
          spaceId: params.spaceId,
          spaceType: params.spaceType,
          pageId: params.pageId,
        };
    if (!scope.spaceId || !scope.spaceType) {
      throw new ForbiddenException('AI scope requires a canonical spaceId');
    }
    const messages: EngineMessage[] = [];
    if (params.systemInstruction) {
      messages.push({
        role: 'system',
        content: params.systemInstruction,
      });
    }
    messages.push({
      role: 'user',
      content: params.prompt,
    });

    const response = await this.engine.chatSync({
      messages,
      space_id: scope.spaceId,
      space_type: scope.spaceType,
      page_id: scope.pageId ?? null,
      stateless: true,
      intent_hint: 'direct',
      context:
        params.temperature !== undefined
          ? { temperature: params.temperature }
          : {},
    });

    return { text: response.content };
  }
}
