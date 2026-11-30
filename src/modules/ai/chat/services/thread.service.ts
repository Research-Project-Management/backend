import {
  Inject,
  Injectable,
  UnprocessableEntityException,
} from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { AI_ENGINE_PORT } from '../../ai.constant';
import { AccessService } from '../../access/services/access.service';
import type { IAiEnginePort } from '../../engine/engine.port';
import { SessionService } from './session.service';

@Injectable()
export class ThreadService {
  constructor(
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
    private readonly accessService: AccessService,
    private readonly sessionService: SessionService,
  ) {}

  async followEvents(
    userId: string,
    chatId: string,
    reply: FastifyReply,
    opts?: { spaceId?: string; afterSeq?: number; lastEventId?: string },
  ): Promise<void> {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      opts?.spaceId,
    );
    return this.engine.followStream(scope.spaceId, chatId, reply, opts);
  }

  async getThreadState(userId: string, chatId: string, rawSpaceId?: string) {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    return this.engine.getThreadState(scope.spaceId, chatId);
  }

  async cancel(userId: string, chatId: string, rawSpaceId?: string) {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    await this.engine.cancelThread(scope.spaceId, chatId);
    return { chatId, spaceId: scope.spaceId, status: 'cancelling' as const };
  }

  async revertTurn(
    userId: string,
    traceId: string,
    rawSpaceId?: string,
    authorization?: string,
    entityIds?: string[],
  ) {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    return this.engine.revertTurn(
      traceId,
      scope.spaceId,
      authorization,
      entityIds,
    );
  }

  async listCheckpoints(
    userId: string,
    chatId: string,
    rawSpaceId?: string,
    limit?: number,
  ) {
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    return this.engine.listThreadCheckpoints(chatId, scope.spaceId, limit);
  }

  async rewindThread(
    userId: string,
    chatId: string,
    checkpointId: string,
    rawSpaceId?: string,
    authorization?: string,
    revertTraceIds?: string[],
  ) {
    const cleanCheckpoint = (checkpointId || '').trim();
    if (!cleanCheckpoint) {
      throw new UnprocessableEntityException('checkpointId is required');
    }
    const scope = await this.accessService.authorizeChatAccess(
      userId,
      chatId,
      rawSpaceId,
    );
    const rewound = await this.engine.rewindThread(
      chatId,
      scope.spaceId,
      cleanCheckpoint,
      authorization,
      revertTraceIds,
    );
    await this.sessionService.syncRewoundThread(
      userId,
      chatId,
      scope.spaceId,
      rewound.message_count,
    );
    return rewound;
  }
}
