import { Injectable } from '@nestjs/common';
import { RedisCacheService } from '@/core';
import { computeProjectBreakdown } from '../domain/analytics-breakdown.domain';
import { buildWeeklyProgressReport } from '../domain/analytics-report.domain';
import { computeProjectSummary } from '../domain/analytics-summary.domain';
import {
  computeProjectThroughput,
  resolveThroughputWindow,
} from '../domain/analytics-throughput.domain';
import { ANALYTICS_REDIS_KEYS } from '../constants/redis-keys.constant';
import { AnalyticsRepository } from '../repositories/analytics.repository';
import type {
  ProjectAnalyticsBreakdown,
  ProjectAnalyticsSummary,
  ProjectThroughputSeries,
  ThroughputGranularity,
  ThroughputRange,
  WeeklyProgressReport,
} from '../types/analytics.types';

const MS_PER_DAY = 86_400_000;

@Injectable()
export class AnalyticsService {
  /** Single-flight coalescer preventing analytics cache stampede under 500-1000 concurrent users */
  private readonly inflight = new Map<string, Promise<unknown>>();

  constructor(
    private readonly analyticsRepo: AnalyticsRepository,
    private readonly redisCache: RedisCacheService,
  ) {}

  private async getOrCompute<T>(
    cacheKey: string,
    compute: () => Promise<T>,
  ): Promise<T> {
    const cached = await this.redisCache.get<T>(cacheKey);
    if (cached !== null && cached !== undefined) {
      return cached;
    }

    const existing = this.inflight.get(cacheKey);
    if (existing) {
      return existing as Promise<T>;
    }

    const promise = (async (): Promise<T> => {
      const fresh = await compute();
      await this.redisCache.set(
        cacheKey,
        fresh,
        ANALYTICS_REDIS_KEYS.ttlSeconds,
      );
      return fresh;
    })().finally(() => {
      this.inflight.delete(cacheKey);
    });

    this.inflight.set(cacheKey, promise);
    return promise;
  }

  async getSummary(projectId: string): Promise<ProjectAnalyticsSummary> {
    const cacheKey = ANALYTICS_REDIS_KEYS.summary(projectId);
    return this.getOrCompute(cacheKey, async () => {
      const ctx = await this.analyticsRepo.resolveProjectContext(projectId);
      const [workItems, milestones, relations, assets] = await Promise.all([
        this.analyticsRepo.findSummaryWorkItems(projectId),
        this.analyticsRepo.findProjectMilestones(projectId),
        this.analyticsRepo.findBlockingRelations(projectId),
        this.analyticsRepo.findResearchAssets(ctx.spaceIds),
      ]);
      return computeProjectSummary(
        {
          projectId,
          projectName: ctx.projectName,
          memberCount: ctx.memberCount,
          assets,
        },
        workItems,
        milestones,
        relations,
      );
    });
  }

  async getThroughput(
    projectId: string,
    range: ThroughputRange = '30d',
    granularity?: ThroughputGranularity,
  ): Promise<ProjectThroughputSeries> {
    const resolvedGranularity =
      granularity ?? (range === '90d' ? 'week' : 'day');
    const cacheKey = ANALYTICS_REDIS_KEYS.throughput(
      projectId,
      range,
      resolvedGranularity,
    );
    return this.getOrCompute(cacheKey, async () => {
      const { from } = resolveThroughputWindow(range);
      const items = await this.analyticsRepo.findThroughputWorkItems(
        projectId,
        from,
      );
      return computeProjectThroughput(projectId, items, range, granularity);
    });
  }

  async getBreakdown(
    projectId: string,
    milestoneId?: string,
  ): Promise<ProjectAnalyticsBreakdown> {
    const scope = milestoneId ?? 'all';
    const cacheKey = ANALYTICS_REDIS_KEYS.breakdown(projectId, scope);
    return this.getOrCompute(cacheKey, async () => {
      const ctx = await this.analyticsRepo.resolveProjectContext(projectId);
      const [items, memberAssets] = await Promise.all([
        this.analyticsRepo.findBreakdownWorkItems(projectId, milestoneId),
        this.analyticsRepo.findMemberAssetContributions(
          projectId,
          ctx.spaceIds,
        ),
      ]);
      return computeProjectBreakdown(
        projectId,
        items,
        milestoneId ?? null,
        new Date(),
        memberAssets,
      );
    });
  }

  async getWeeklyReport(
    projectId: string,
    days = 7,
  ): Promise<WeeklyProgressReport> {
    const now = new Date();
    const from = new Date(now.getTime() - days * MS_PER_DAY);
    const [ctx, summary] = await Promise.all([
      this.analyticsRepo.resolveProjectContext(projectId),
      this.getSummary(projectId),
    ]);
    const activity = await this.analyticsRepo.findWeeklyReportActivity(
      projectId,
      ctx.spaceIds,
      from,
    );

    return buildWeeklyProgressReport(
      {
        projectId,
        projectName: ctx.projectName,
        rangeDays: days,
        from,
        to: now,
        summary,
        ...activity,
      },
      now,
    );
  }
}
