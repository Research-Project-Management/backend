/**
 * modules/bff/bff.service.ts
 * Thin Web BFF orchestrator: composes domain services in parallel with
 * Circuit Breaker, Timeout, Singleflight cache, and payload normalization.
 * Strictly 1-way dependency: BFF -> Domain Services (zero Prisma access).
 *
 * Note on freshness: `projects` and `work-item` mutations actively invalidate
 * BFF caches via EventEmitter2. Chat unread counters & channel lists expire
 * via short TTL (15-20s) since realtime badges are pushed over Socket.IO.
 */

import { Injectable, Logger, Optional } from '@nestjs/common';
import { CoreService } from '@/modules/project/project/core/core.service';
import type { EnrichedProject } from '@/modules/project/project/core/types/project.type';
import { OverviewService } from '@/modules/project/insight/overview/overview.service';
import type { ProjectOverviewResponseDto } from '@/modules/project/insight/overview/dto/project-overview-response.dto';
import { YourWorkService } from '@/modules/project/personal/your-work/your-work.service';
import type { YourWorkSummaryDto } from '@/modules/project/personal/your-work/dto/your-work.dto';
import { ChatService } from '@/modules/project/chat/services/chat.service';
import { ProjectChannelService } from '@/modules/project/chat/services/project-channel.service';
import { ExperimentsFacade } from '@/modules/experiments/experiments.facade';
import {
  EditorBootstrapService,
  type BootstrapEditorParams,
  type EditorBootstrapResponseDto,
} from '@/modules/pages';
import {
  BFF_CACHE_KEYS,
  BFF_CACHE_TTL_SECONDS,
  BffCacheService,
} from './bff.cache';
import {
  BffSectionCircuitBreaker,
  DEFAULT_BFF_SECTION_TIMEOUT_MS,
  settleOptionalSection,
  summarizeSectionOutcomes,
} from './bff.resilience';

export interface BffResponseMeta {
  channel: 'web';
  partial: boolean;
  degradedSections: string[];
  timedOutSections: string[];
  circuitOpenSections: string[];
  cacheHit: boolean;
  generatedAt: string;
  durationMs: number;
}

export interface BffEnvelope<TData> {
  data: TData;
  meta: BffResponseMeta;
}

export interface WebSpaceShellData {
  projects: {
    items: EnrichedProject[];
    mySpaceIds: string[];
    sharedSpaceIds: string[];
    total: number;
  };
  yourWork: YourWorkSummaryDto | null;
  chat: {
    totalConversations: number;
    totalUnreadCount: number;
  };
}

export interface WebProjectChannelSummary {
  id: string;
  name: string | null;
  topic: string | null;
  isDefault: boolean;
  memberCount: number;
  unreadCount: number;
  isMuted: boolean;
  isPinned: boolean;
  updatedAt: string;
}

export interface WebSpaceBootstrapData {
  overview: ProjectOverviewResponseDto;
  channels: WebProjectChannelSummary[];
}

export const DEFAULT_EXPERIMENTS_BOOTSTRAP_LIMIT = 100;

export type WebExperimentFacetsSummary = Awaited<
  ReturnType<ExperimentsFacade['getRunFacets']>
>;

export interface WebExperimentsBootstrapData {
  spaceId: string;
  runsLimit: number;
  groups: Awaited<ReturnType<ExperimentsFacade['listExperiments']>>;
  runs: Awaited<ReturnType<ExperimentsFacade['listRuns']>>;
  facets: WebExperimentFacetsSummary;
}

interface ComputedScreen<TData> {
  data: TData;
  degradedSections: string[];
  timedOutSections: string[];
  circuitOpenSections: string[];
  partial: boolean;
  generatedAt: string;
}

const EMPTY_CHAT_SUMMARY = {
  totalConversations: 0,
  totalUnreadCount: 0,
};

const EMPTY_EXPERIMENT_FACETS: WebExperimentFacetsSummary = {
  counts: { all: 0, starred: 0, benchmarks: 0, trash: 0, stalled: 0 },
  devices: [],
  tags: [],
  metricKeys: [],
  paramKeys: [],
};

interface ChatBucketEntry {
  unreadCount?: number | null;
}

function summarizeChatBuckets(buckets: {
  directs: readonly ChatBucketEntry[];
  groups: readonly ChatBucketEntry[];
  projectChannels: readonly ChatBucketEntry[];
}): { totalConversations: number; totalUnreadCount: number } {
  const lists = [buckets.directs, buckets.groups, buckets.projectChannels];
  let totalConversations = 0;
  let totalUnreadCount = 0;

  for (const list of lists) {
    totalConversations += list.length;
    for (const conv of list) {
      if (typeof conv.unreadCount === 'number' && conv.unreadCount > 0) {
        totalUnreadCount += conv.unreadCount;
      }
    }
  }

  return { totalConversations, totalUnreadCount };
}

@Injectable()
export class BffService {
  private readonly logger = new Logger(BffService.name);
  private readonly circuitBreaker: BffSectionCircuitBreaker;
  private readonly sectionTimeoutMs: number;

  constructor(
    private readonly projectCoreService: CoreService,
    private readonly overviewService: OverviewService,
    private readonly yourWorkService: YourWorkService,
    private readonly chatService: ChatService,
    private readonly projectChannelService: ProjectChannelService,
    private readonly bffCache: BffCacheService,
    private readonly editorBootstrapService: EditorBootstrapService,
    private readonly experimentsFacade: ExperimentsFacade,
    @Optional() circuitBreaker?: BffSectionCircuitBreaker,
    @Optional() sectionTimeoutMs?: number,
  ) {
    this.circuitBreaker = circuitBreaker ?? new BffSectionCircuitBreaker();
    this.sectionTimeoutMs =
      typeof sectionTimeoutMs === 'number'
        ? sectionTimeoutMs
        : DEFAULT_BFF_SECTION_TIMEOUT_MS;
  }

  private buildEnvelope<TData>(
    computed: ComputedScreen<TData>,
    cacheHit: boolean,
    startedAt: number,
  ): BffEnvelope<TData> {
    return {
      data: computed.data,
      meta: {
        channel: 'web',
        partial: computed.partial,
        degradedSections: computed.degradedSections,
        timedOutSections: computed.timedOutSections,
        circuitOpenSections: computed.circuitOpenSections,
        cacheHit,
        generatedAt: computed.generatedAt,
        durationMs: Date.now() - startedAt,
      },
    };
  }

  private async executeScreen<TData>(
    cacheKeyOrSpace:
      string | { spaceId: string; buildKey: (epoch: number) => string },
    ttlSeconds: number,
    bypassRead: boolean,
    loader: () => Promise<Omit<ComputedScreen<TData>, 'generatedAt'>>,
  ): Promise<BffEnvelope<TData>> {
    const startedAt = Date.now();
    const compute = async () => {
      const result = await loader();
      return {
        value: {
          ...result,
          generatedAt: new Date().toISOString(),
        },
        cacheable: !result.partial,
      };
    };

    const { value: computed, cacheHit } =
      typeof cacheKeyOrSpace === 'string'
        ? await this.bffCache.getOrCompute<ComputedScreen<TData>>(
            cacheKeyOrSpace,
            { ttlSeconds, bypassRead },
            compute,
          )
        : await this.bffCache.getSpaceVersionedOrCompute<ComputedScreen<TData>>(
            cacheKeyOrSpace.spaceId,
            cacheKeyOrSpace.buildKey,
            { ttlSeconds, bypassRead },
            compute,
          );

    return this.buildEnvelope(computed, cacheHit, startedAt);
  }

  getSpaceShell(
    userId: string,
    options?: { bypassCache?: boolean },
  ): Promise<BffEnvelope<WebSpaceShellData>> {
    return this.executeScreen<WebSpaceShellData>(
      BFF_CACHE_KEYS.spaceShell(userId),
      BFF_CACHE_TTL_SECONDS.spaceShell,
      Boolean(options?.bypassCache),
      async () => {
        const [projectsResult, yourWorkSection, chatSection] =
          await Promise.all([
            this.projectCoreService.findUserProjects(userId),
            settleOptionalSection(
              'yourWork',
              () => this.yourWorkService.getYourWork(undefined, userId),
              null,
              {
                timeoutMs: this.sectionTimeoutMs,
                logger: this.logger,
                circuitBreaker: this.circuitBreaker,
              },
            ),
            settleOptionalSection(
              'chat',
              async () =>
                summarizeChatBuckets(
                  await this.chatService.getUserConversations(userId),
                ),
              EMPTY_CHAT_SUMMARY,
              {
                timeoutMs: this.sectionTimeoutMs,
                logger: this.logger,
                circuitBreaker: this.circuitBreaker,
              },
            ),
          ]);

        const summary = summarizeSectionOutcomes([
          yourWorkSection,
          chatSection,
        ]);

        return {
          data: {
            projects: {
              items: projectsResult.projects,
              mySpaceIds: projectsResult.myProjects
                .map((p) => p.spaceId)
                .filter((spaceId): spaceId is string => Boolean(spaceId)),
              sharedSpaceIds: projectsResult.sharedProjects
                .map((p) => p.spaceId)
                .filter((spaceId): spaceId is string => Boolean(spaceId)),
              total: projectsResult.total,
            },
            yourWork: yourWorkSection.value,
            chat: chatSection.value,
          },
          ...summary,
        };
      },
    );
  }

  getSpaceBootstrap(
    spaceId: string,
    resolvedSpaceId: string,
    userId: string,
    options?: { bypassCache?: boolean },
  ): Promise<BffEnvelope<WebSpaceBootstrapData>> {
    return this.executeScreen<WebSpaceBootstrapData>(
      {
        spaceId: resolvedSpaceId,
        buildKey: (epoch) =>
          BFF_CACHE_KEYS.spaceBootstrap(resolvedSpaceId, epoch, userId),
      },
      BFF_CACHE_TTL_SECONDS.spaceBootstrap,
      Boolean(options?.bypassCache),
      async () => {
        const [overview, channelsSection] = await Promise.all([
          this.overviewService.getProjectOverview(resolvedSpaceId),
          settleOptionalSection<WebProjectChannelSummary[]>(
            'channels',
            async () => {
              const channels =
                await this.projectChannelService.getProjectChannels(
                  resolvedSpaceId,
                  userId,
                );
              return channels.map((ch) => ({
                id: ch.id,
                name: ch.name,
                topic: ch.topic,
                isDefault: ch.isDefault,
                memberCount: ch.memberCount,
                unreadCount: ch.unreadCount,
                isMuted: ch.isMuted,
                isPinned: ch.isPinned,
                updatedAt: ch.updatedAt,
              }));
            },
            [],
            {
              timeoutMs: this.sectionTimeoutMs,
              logger: this.logger,
              circuitBreaker: this.circuitBreaker,
            },
          ),
        ]);

        const summary = summarizeSectionOutcomes([channelsSection]);

        return {
          data: {
            overview,
            channels: channelsSection.value,
          },
          ...summary,
        };
      },
    );
  }

  async getExperimentsBootstrap(
    rawSpaceId: string,
    userId: string,
    options?: { limit?: number; bypassCache?: boolean },
  ): Promise<BffEnvelope<WebExperimentsBootstrapData>> {
    const resolvedSpaceId = await this.experimentsFacade.resolveSpaceAccess(
      userId,
      rawSpaceId,
      'read',
    );
    const rawLimit =
      typeof options?.limit === 'number' && Number.isFinite(options.limit)
        ? Math.trunc(options.limit)
        : DEFAULT_EXPERIMENTS_BOOTSTRAP_LIMIT;
    const runsLimit = Math.min(200, Math.max(20, rawLimit));

    return this.executeScreen<WebExperimentsBootstrapData>(
      {
        spaceId: resolvedSpaceId,
        buildKey: (epoch) =>
          BFF_CACHE_KEYS.experimentsBootstrap(
            resolvedSpaceId,
            epoch,
            runsLimit,
          ),
      },
      BFF_CACHE_TTL_SECONDS.experimentsBootstrap,
      Boolean(options?.bypassCache),
      async () => {
        const [groups, runsSection, facetsSection] = await Promise.all([
          this.experimentsFacade.listExperiments(resolvedSpaceId, false),
          settleOptionalSection<
            Awaited<ReturnType<ExperimentsFacade['listRuns']>>
          >(
            'runs',
            () =>
              this.experimentsFacade.listRuns(resolvedSpaceId, {
                sortBy: 'createdAt',
                sortDir: 'desc',
                limit: runsLimit,
                offset: 0,
              }),
            { items: [], total: 0, nextCursor: null, hasNextPage: false },
            {
              timeoutMs: this.sectionTimeoutMs,
              logger: this.logger,
              circuitBreaker: this.circuitBreaker,
            },
          ),
          settleOptionalSection<WebExperimentFacetsSummary>(
            'facets',
            () => this.experimentsFacade.getRunFacets(resolvedSpaceId),
            EMPTY_EXPERIMENT_FACETS,
            {
              timeoutMs: this.sectionTimeoutMs,
              logger: this.logger,
              circuitBreaker: this.circuitBreaker,
            },
          ),
        ]);

        const summary = summarizeSectionOutcomes([runsSection, facetsSection]);

        return {
          data: {
            spaceId: resolvedSpaceId,
            runsLimit,
            groups,
            runs: runsSection.value,
            facets: facetsSection.value,
          },
          ...summary,
        };
      },
    );
  }

  async getEditorBootstrap(
    params: BootstrapEditorParams,
  ): Promise<BffEnvelope<EditorBootstrapResponseDto>> {
    const startedAt = Date.now();
    const result = await this.editorBootstrapService.bootstrapEditor(params);
    const degradedBranches = result.degradedBranches ?? [];

    return {
      data: result,
      meta: {
        channel: 'web',
        partial: result.degraded || degradedBranches.length > 0,
        degradedSections: [...degradedBranches],
        timedOutSections: [],
        circuitOpenSections: [],
        cacheHit: false,
        generatedAt: result.serverTimestamp || new Date().toISOString(),
        durationMs: Date.now() - startedAt,
      },
    };
  }
}
