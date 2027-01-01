import { Processor, WorkerHost } from '@nestjs/bullmq';
import {
  Inject,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import type { Job } from 'bullmq';
import {
  AI_ENGINE_PORT,
  AI_JOB_CLEANUP_EPHEMERAL_UPLOADS,
  AI_JOB_DELETE_FILE,
  AI_JOB_INGEST_FILE,
  AI_JOB_TIMELINE_DIGEST,
  AI_KNOWLEDGE_QUEUE,
} from '../../ai.constant';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import type { IAiEnginePort } from '../../engine/engine.port';
import type { EngineTimelineDigestInput } from '../../engine/types/engine.type';
import { getDefaultResourceGovernor } from '@/core/infrastructure/resource/system-resource-governor';
import { KnowledgeIngestService } from '../services/ingest.service';
import { EphemeralUploadCleanupService } from '../services/ephemeral-upload-cleanup.service';
import type { KnowledgeFileJobData } from '../types/knowledge.type';

const resolvedAiKnowledgeConcurrency =
  Number(process.env.AI_KNOWLEDGE_CONCURRENCY) ||
  getDefaultResourceGovernor().getTierBudgets().aiKnowledgeConcurrency;

@Processor(AI_KNOWLEDGE_QUEUE, { concurrency: resolvedAiKnowledgeConcurrency })
export class KnowledgeQueueProcessor
  extends WorkerHost
  implements OnApplicationBootstrap
{
  private readonly logger = new Logger(KnowledgeQueueProcessor.name);

  constructor(
    private readonly ingestService: KnowledgeIngestService,
    private readonly cleanupService: EphemeralUploadCleanupService,
    @Optional()
    @Inject(AI_ENGINE_PORT)
    private readonly engine?: IAiEnginePort,
    @Optional()
    @InjectQueue(AI_KNOWLEDGE_QUEUE)
    private readonly queue?: Queue,
  ) {
    super();
  }

  onApplicationBootstrap(): void {
    try {
      this.worker?.on('error', (err) => {
        this.logger.warn(`AI Knowledge worker error: ${err.message}`);
      });
    } catch {
      // Worker disabled in lightweight test bootstrap
    }
    void this.scheduleMaintenanceJobs();
  }

  private async scheduleMaintenanceJobs(): Promise<void> {
    const queue = this.queue as
      | (Queue & {
          upsertJobScheduler?(
            id: string,
            repeatOpt: { pattern: string },
            job: { name: string; opts?: Record<string, unknown> },
          ): Promise<unknown>;
        })
      | undefined;
    if (!queue?.upsertJobScheduler) return;
    try {
      await queue.upsertJobScheduler(
        'ai-repeat-cleanup-ephemeral-uploads',
        { pattern: '15 * * * *' },
        {
          name: AI_JOB_CLEANUP_EPHEMERAL_UPLOADS,
          opts: { removeOnComplete: 100, removeOnFail: 200 },
        },
      );
    } catch (err: unknown) {
      this.logger.warn(
        `Failed to schedule ephemeral AI upload cleanup: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async process(job: Job<unknown>): Promise<void> {
    if (job.name === AI_JOB_CLEANUP_EPHEMERAL_UPLOADS) {
      await this.cleanupService.cleanupExpired(100);
      return;
    }
    if (job.name === AI_JOB_DELETE_FILE) {
      const data = job.data as {
        fileId: string;
        authorId: string;
        spaceId?: string | null;
      };
      await this.ingestService.removeStorageFileKnowledge(data);
      return;
    }

    if (job.name === AI_JOB_INGEST_FILE) {
      await this.ingestService.ingestStorageFile(
        job.data as KnowledgeFileJobData,
        { rethrowOnFailure: true },
      );
      return;
    }

    if (job.name === AI_JOB_TIMELINE_DIGEST && this.engine) {
      await this.engine.upsertTimelineDigest(
        job.data as EngineTimelineDigestInput,
      );
    }
  }
}
