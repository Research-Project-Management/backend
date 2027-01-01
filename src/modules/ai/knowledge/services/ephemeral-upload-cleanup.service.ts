import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { getErrorMessage } from '@/core';
import {
  AI_ENGINE_PORT,
  AI_EPHEMERAL_UPLOAD_TTL_HOURS,
} from '../../ai.constant';
import type { IAiEnginePort } from '../../engine/engine.port';
import { readMetadataRecord } from '../domain/knowledge.mapper';
import { KnowledgeRepository } from '../knowledge.repository';

@Injectable()
export class EphemeralUploadCleanupService {
  private readonly logger = new Logger(EphemeralUploadCleanupService.name);

  constructor(
    private readonly repo: KnowledgeRepository,
    @Inject(AI_ENGINE_PORT) private readonly engine: IAiEnginePort,
    @Optional() @Inject(FILES_PORT) private readonly filesPort?: IFilesPort,
  ) {}

  async cleanupExpired(limit = 100, now = new Date()): Promise<number> {
    const ttlHours = Math.max(
      1,
      Number(process.env.AI_EPHEMERAL_UPLOAD_TTL_HOURS) ||
        AI_EPHEMERAL_UPLOAD_TTL_HOURS,
    );
    const cutoff = new Date(now.getTime() - ttlHours * 60 * 60 * 1000);
    const files = await this.repo.findExpiredEphemeralUploads(cutoff, limit);
    let cleaned = 0;

    for (const file of files) {
      const metadata = readMetadataRecord(file.metadata);
      const sourceId =
        (typeof metadata.ragDocId === 'string' && metadata.ragDocId.trim()) ||
        file.blobId ||
        file.id;

      try {
        await this.engine
          .deleteKnowledgeSource(
            file.spaceId,
            file.blobId ? 'file' : 'upload',
            sourceId,
          )
          .catch((err: unknown) => {
            this.logger.warn(
              `Ephemeral vector cleanup failed for ${file.id}: ${getErrorMessage(err)}`,
            );
          });
        await this.repo.softDeleteFileNode(file.id);
        await this.filesPort
          ?.detachBlobRef('ai_file_node', file.id)
          .catch((err: unknown) => {
            this.logger.warn(
              `Ephemeral blob detach failed for ${file.id}: ${getErrorMessage(err)}`,
            );
          });
        cleaned += 1;
      } catch (err: unknown) {
        this.logger.warn(
          `Ephemeral upload cleanup failed for ${file.id}: ${getErrorMessage(err)}`,
        );
      }
    }

    if (files.length > 0) {
      this.logger.log(
        `Cleaned ${cleaned}/${files.length} expired ephemeral AI uploads (TTL ${ttlHours}h)`,
      );
    }
    return cleaned;
  }
}
