import type { Logger } from '@nestjs/common';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { EntityType } from '@prisma/client';
import type { PrismaService, RedisCacheService } from '@/core';
import type { IFilesPort } from '@/modules/files/types/files.type';
import type { AccessService } from '@/modules/project/project/access';
import type { AttachmentRepository } from '../attachment.repository';

export interface AttachmentHelperDeps {
  attachmentRepository: AttachmentRepository;
  prismaService: PrismaService;
  filesPort?: IFilesPort;
  eventEmitter?: EventEmitter2;
  cache?: RedisCacheService;
  accessService?: AccessService;
  logger: Logger;
  assertProjectWriteAccess: (
    projectId: string | null | undefined,
    userId: string,
  ) => Promise<void>;
  invalidateCache: (
    projectId?: string | null,
    workItemId?: string,
  ) => Promise<void>;
  findWorkItem: (
    workItemId: string,
  ) => Promise<{ id: string; projectId: string | null } | null>;
  requireWorkItem: (
    workItemId: string,
  ) => Promise<{ id: string; projectId: string | null }>;
  emitAttachmentEvent: (
    event: 'attachment.created' | 'attachment.deleted',
    payload: {
      attachmentId: string;
      entityType: EntityType;
      entityId: string;
      authorId?: string;
      projectId?: string | null;
    },
  ) => void;
  buildAttachmentMutationResponse: <
    K extends string,
    V extends Record<string, unknown>,
  >(
    workItemId: string,
    message: string,
    extraKey?: K,
    extraValue?: V,
  ) => Promise<Record<string, unknown>>;
}
