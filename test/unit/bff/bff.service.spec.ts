import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { RedisCacheService } from '@/core';
import { BffCacheService } from '@/modules/bff/bff.cache';
import { BffSectionCircuitBreaker } from '@/modules/bff/bff.resilience';
import { BffService } from '@/modules/bff/bff.service';
import type { ExperimentsFacade } from '@/modules/experiments/experiments.facade';
import type { EditorBootstrapService } from '@/modules/pages';
import type { ChatService } from '@/modules/project/chat/services/chat.service';
import type { ProjectChannelService } from '@/modules/project/chat/services/project-channel.service';
import type { CoreService } from '@/modules/project/project/core/core.service';
import type { OverviewService } from '@/modules/project/insight/overview/overview.service';
import type { YourWorkService } from '@/modules/project/personal/your-work/your-work.service';

describe('BffService Seam', () => {
  let service: BffService;
  let bffCache: BffCacheService;
  let circuitBreaker: BffSectionCircuitBreaker;
  let redisStore: Map<string, unknown>;
  let redisCacheMock: {
    get: jest.Mock;
    set: jest.Mock;
    incr: jest.Mock;
    del: jest.Mock;
    delPattern: jest.Mock;
  };
  let projectCoreService: { findUserProjects: jest.Mock };
  let overviewService: { getProjectOverview: jest.Mock };
  let yourWorkService: { getYourWork: jest.Mock };
  let chatService: { getUserConversations: jest.Mock };
  let projectChannelService: { getProjectChannels: jest.Mock };
  let editorBootstrapService: { bootstrapEditor: jest.Mock };
  let experimentsFacade: {
    resolveSpaceAccess: jest.Mock;
    listExperiments: jest.Mock;
    listRuns: jest.Mock;
    getRunFacets: jest.Mock;
  };

  beforeEach(() => {
    redisStore = new Map<string, unknown>();
    redisCacheMock = {
      get: jest.fn(async (key: string) =>
        redisStore.has(key) ? redisStore.get(key) : null,
      ),
      set: jest.fn(async (key: string, value: unknown) => {
        redisStore.set(key, value);
      }),
      incr: jest.fn(async (key: string) => {
        const next = (Number(redisStore.get(key)) || 0) + 1;
        redisStore.set(key, next);
        return next;
      }),
      del: jest.fn(async (key: string) => {
        redisStore.delete(key);
      }),
      delPattern: jest.fn(async () => undefined),
    };

    bffCache = new BffCacheService(
      redisCacheMock as unknown as RedisCacheService,
    );
    circuitBreaker = new BffSectionCircuitBreaker();
    projectCoreService = { findUserProjects: jest.fn() };
    overviewService = { getProjectOverview: jest.fn() };
    yourWorkService = { getYourWork: jest.fn() };
    chatService = { getUserConversations: jest.fn() };
    projectChannelService = { getProjectChannels: jest.fn() };
    editorBootstrapService = { bootstrapEditor: jest.fn() };
    experimentsFacade = {
      resolveSpaceAccess: jest.fn(),
      listExperiments: jest.fn(),
      listRuns: jest.fn(),
      getRunFacets: jest.fn(),
    };

    service = new BffService(
      projectCoreService as unknown as CoreService,
      overviewService as unknown as OverviewService,
      yourWorkService as unknown as YourWorkService,
      chatService as unknown as ChatService,
      projectChannelService as unknown as ProjectChannelService,
      bffCache,
      editorBootstrapService as unknown as EditorBootstrapService,
      experimentsFacade as unknown as ExperimentsFacade,
      circuitBreaker,
    );
  });

  describe('getSpaceShell (cache, Singleflight, CircuitBreaker & section timeout)', () => {
    it('normalizes projects/chat unread counts, serves cached generatedAt, and writes back on bypassCache', async () => {
      projectCoreService.findUserProjects.mockResolvedValue({
        projects: [
          { id: 'p1', spaceId: 'space-1', name: 'Flux' },
          { id: 'p2', spaceId: 'space-2', name: 'Shared' },
        ],
        myProjects: [{ id: 'p1', spaceId: 'space-1', name: 'Flux' }],
        sharedProjects: [{ id: 'p2', spaceId: 'space-2', name: 'Shared' }],
        total: 2,
      });
      yourWorkService.getYourWork.mockResolvedValue({ assignedCount: 4 });
      chatService.getUserConversations.mockResolvedValue({
        directs: [{ id: 'c1', unreadCount: 3 }],
        groups: [{ id: 'c2', unreadCount: 2 }],
        projectChannels: [{ id: 'c3', unreadCount: 1 }],
      });

      const first = await service.getSpaceShell('user-1');
      expect(first.data.projects).toEqual({
        items: [
          { id: 'p1', spaceId: 'space-1', name: 'Flux' },
          { id: 'p2', spaceId: 'space-2', name: 'Shared' },
        ],
        mySpaceIds: ['space-1'],
        sharedSpaceIds: ['space-2'],
        total: 2,
      });
      expect(first.data.chat).toEqual({
        totalConversations: 3,
        totalUnreadCount: 6,
      });
      expect(first.meta.cacheHit).toBe(false);

      const cached = await service.getSpaceShell('user-1');
      expect(cached.meta.cacheHit).toBe(true);
      expect(cached.meta.generatedAt).toBe(first.meta.generatedAt);
      expect(projectCoreService.findUserProjects).toHaveBeenCalledTimes(1);

      projectCoreService.findUserProjects.mockResolvedValueOnce({
        projects: [{ id: 'p3', name: 'Fresh' }],
        myProjects: [{ id: 'p3', name: 'Fresh' }],
        sharedProjects: [],
        total: 1,
      });
      const refreshed = await service.getSpaceShell('user-1', {
        bypassCache: true,
      });
      expect(refreshed.meta.cacheHit).toBe(false);
      expect(refreshed.data.projects.total).toBe(1);

      const afterRefresh = await service.getSpaceShell('user-1');
      expect(afterRefresh.meta.cacheHit).toBe(true);
      expect(afterRefresh.data.projects.total).toBe(1);
    });

    it('coalesces concurrent cold-cache requests via Singleflight and clears inFlight on rejection', async () => {
      projectCoreService.findUserProjects.mockImplementationOnce(
        () =>
          new Promise((resolve) =>
            setTimeout(
              () =>
                resolve({
                  projects: [{ id: 'p1', name: 'Flux' }],
                  myProjects: [{ id: 'p1', name: 'Flux' }],
                  sharedProjects: [],
                  total: 1,
                }),
              20,
            ),
          ),
      );
      yourWorkService.getYourWork.mockResolvedValue({ assignedCount: 1 });
      chatService.getUserConversations.mockResolvedValue({
        directs: [],
        groups: [],
        projectChannels: [],
      });

      const results = await Promise.all([
        service.getSpaceShell('user-1'),
        service.getSpaceShell('user-1'),
        service.getSpaceShell('user-1'),
      ]);
      expect(results).toHaveLength(3);
      expect(projectCoreService.findUserProjects).toHaveBeenCalledTimes(1);
      expect(bffCache.getInFlightCount()).toBe(0);

      projectCoreService.findUserProjects.mockRejectedValueOnce(
        new Error('db failure'),
      );
      await expect(service.getSpaceShell('user-2')).rejects.toThrow(
        'db failure',
      );
      expect(bffCache.getInFlightCount()).toBe(0);
    });

    it('degrades optional sections without caching partial payloads, opens CircuitBreaker after 3 failures, and enforces timeouts', async () => {
      projectCoreService.findUserProjects.mockResolvedValue({
        projects: [],
        myProjects: [],
        sharedProjects: [],
        total: 0,
      });
      yourWorkService.getYourWork.mockResolvedValue({ assignedCount: 0 });
      chatService.getUserConversations.mockRejectedValue(
        new Error('chat service down'),
      );

      await service.getSpaceShell('user-1');
      await service.getSpaceShell('user-1');
      const third = await service.getSpaceShell('user-1');
      expect(third.meta.circuitOpenSections).toEqual(['chat']);

      const fourth = await service.getSpaceShell('user-1');
      expect(fourth.meta.partial).toBe(true);
      expect(fourth.meta.circuitOpenSections).toEqual(['chat']);
      expect(chatService.getUserConversations).toHaveBeenCalledTimes(3);
      expect(redisCacheMock.set).not.toHaveBeenCalled();

      // Section timeout enforcement
      const fastTimeoutService = new BffService(
        projectCoreService as unknown as CoreService,
        overviewService as unknown as OverviewService,
        yourWorkService as unknown as YourWorkService,
        chatService as unknown as ChatService,
        projectChannelService as unknown as ProjectChannelService,
        bffCache,
        editorBootstrapService as unknown as EditorBootstrapService,
        experimentsFacade as unknown as ExperimentsFacade,
        new BffSectionCircuitBreaker(),
        25,
      );
      chatService.getUserConversations.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            const t = setTimeout(
              () => resolve({ directs: [], groups: [], projectChannels: [] }),
              200,
            );
            t.unref();
          }),
      );

      const timedOut = await fastTimeoutService.getSpaceShell('user-9');
      expect(timedOut.meta.partial).toBe(true);
      expect(timedOut.meta.timedOutSections).toEqual(['chat']);
    });
  });

  describe('getSpaceBootstrap & getEditorBootstrap', () => {
    it('aggregates project overview + shaped channels, propagates NotFoundException, and wraps EditorBootstrap envelope', async () => {
      overviewService.getProjectOverview.mockResolvedValue({
        id: 'proj-1',
        name: 'Research Paper',
      });
      projectChannelService.getProjectChannels.mockResolvedValue([
        {
          id: 'ch-1',
          type: 'project_channel',
          name: 'general',
          topic: 'Main',
          avatar: null,
          projectId: 'proj-1',
          isDefault: true,
          memberCount: 3,
          unreadCount: 1,
          isMuted: false,
          isPinned: true,
          updatedAt: '2026-11-25T00:00:00.000Z',
        },
      ]);

      const projBootstrap = await service.getSpaceBootstrap(
        'space-1',
        'proj-1',
        'user-1',
      );
      expect(projBootstrap.data.overview).toEqual({
        id: 'proj-1',
        name: 'Research Paper',
      });
      expect(projBootstrap.data.channels).toEqual([
        {
          id: 'ch-1',
          name: 'general',
          topic: 'Main',
          isDefault: true,
          memberCount: 3,
          unreadCount: 1,
          isMuted: false,
          isPinned: true,
          updatedAt: '2026-11-25T00:00:00.000Z',
        },
      ]);
      expect(projBootstrap.meta.partial).toBe(false);

      overviewService.getProjectOverview.mockRejectedValueOnce(
        new NotFoundException('Project not found'),
      );
      await expect(
        service.getSpaceBootstrap('space-missing', 'missing-proj', 'user-1'),
      ).rejects.toThrow(NotFoundException);

      editorBootstrapService.bootstrapEditor.mockResolvedValue({
        tree: [],
        degraded: true,
        degradedBranches: ['lastBuild'],
        serverTimestamp: '2026-11-25T07:00:00.000Z',
      });
      const editorRes = await service.getEditorBootstrap({
        pageOrSpaceId: 'page-1',
        userId: 'user-1',
      });
      expect(editorRes.meta).toMatchObject({
        channel: 'web',
        partial: true,
        degradedSections: ['lastBuild'],
        generatedAt: '2026-11-25T07:00:00.000Z',
      });
    });
  });

  describe('BffSectionCircuitBreaker & BffCacheService invalidation', () => {
    it('enforces single-probe HALF_OPEN lock without mutating on getStats, and invalidates caches on domain events', async () => {
      let nowMs = 1_000;
      const breaker = new BffSectionCircuitBreaker(2, 10_000, () => nowMs);

      breaker.recordFailure('chat');
      breaker.recordFailure('chat');
      expect(breaker.getState('chat')).toBe('OPEN');
      expect(breaker.tryAcquire('chat')).toBe(false);

      nowMs += 10_001;
      expect(breaker.getStats()).toEqual([
        {
          section: 'chat',
          state: 'HALF_OPEN',
          consecutiveFailures: 2,
          halfOpenInFlight: false,
        },
      ]);
      expect(breaker.tryAcquire('chat')).toBe(true);
      expect(breaker.tryAcquire('chat')).toBe(false);

      breaker.recordFailure('chat');
      expect(breaker.getState('chat')).toBe('OPEN');

      nowMs += 10_001;
      expect(breaker.tryAcquire('chat')).toBe(true);
      breaker.recordSuccess('chat');
      expect(breaker.getState('chat')).toBe('CLOSED');

      // O(1) Epoch-based event invalidation (zero delPattern Redis SCANs)
      await bffCache.handleProjectChanged({
        spaceId: 'space-42',
        actorId: 'owner-1',
        verb: 'member_added',
        newValue: 'member-2',
      });
      expect(redisCacheMock.incr).toHaveBeenCalledWith(
        'flux:bff:web:epoch:space-42',
      );
      expect(redisCacheMock.delPattern).not.toHaveBeenCalled();
      expect(redisCacheMock.del).toHaveBeenCalledWith(
        'flux:bff:web:space-shell:owner-1',
      );
      expect(redisCacheMock.del).toHaveBeenCalledWith(
        'flux:bff:web:space-shell:member-2',
      );

      redisCacheMock.incr.mockClear();
      await bffCache.handleProjectChanged({
        entityId: 'item-should-not-be-a-space',
        spaceId: 'space-42',
        actorId: 'owner-1',
      });
      expect(redisCacheMock.incr).toHaveBeenCalledWith(
        'flux:bff:web:epoch:space-42',
      );

      redisCacheMock.incr.mockRejectedValueOnce(new Error('redis incr down'));
      redisCacheMock.set.mockRejectedValueOnce(new Error('redis down'));
      await expect(
        bffCache.handleWorkItemChanged({
          projectId: 'proj-99',
          spaceId: 'space-99',
          actorId: 'actor-7',
        }),
      ).resolves.toBeUndefined();

      await bffCache.handleExperimentsChanged({ spaceId: 'space-77' });
      expect(redisCacheMock.incr).toHaveBeenCalledWith(
        'flux:bff:web:epoch:space-77',
      );
      expect(redisCacheMock.delPattern).not.toHaveBeenCalled();
    });

    it('enforces sliding-window failure decay and O(1) bounded LRU capacity on BffSectionCircuitBreaker', () => {
      let clock = 10_000;
      const breaker = new BffSectionCircuitBreaker(
        3,
        15_000,
        () => clock,
        5_000,
        2,
      );

      // Sparse failures outside 5_000ms window decay back to 1 instead of tripping OPEN
      breaker.recordFailure('runs');
      clock += 3_000;
      breaker.recordFailure('runs');
      expect(breaker.getState('runs')).toBe('CLOSED');

      clock += 6_000; // > failureWindowMs -> stale failure count decays
      breaker.recordFailure('runs');
      expect(breaker.getState('runs')).toBe('CLOSED');
      expect(breaker.getStats()).toEqual([
        {
          section: 'runs',
          state: 'CLOSED',
          consecutiveFailures: 1,
          halfOpenInFlight: false,
        },
      ]);

      // LRU eviction at maxCircuits = 2: touch 'runs' then insert 'facets' and 'chat'
      breaker.recordFailure('facets');
      breaker.recordFailure('runs'); // promotes 'runs' to MRU so 'facets' is LRU
      breaker.recordFailure('chat'); // evicts 'facets'
      expect(breaker.getStats().map((s) => s.section)).toEqual([
        'runs',
        'chat',
      ]);
    });
  });

  describe('getExperimentsBootstrap (RBAC pre-check, O(1) epoch key, partial degradation)', () => {
    it('authorizes before cache lookup, resolves personal space, caches under v0 epoch, and serves fresh after O(1) epoch bump', async () => {
      experimentsFacade.resolveSpaceAccess.mockResolvedValue('user-1');
      experimentsFacade.listExperiments.mockResolvedValue([
        { id: 'exp-1', code: 'EXP-1', name: 'Baseline' },
      ]);
      experimentsFacade.listRuns.mockResolvedValue({
        items: [{ id: 'run-1', name: 'Run 1', status: 'completed' }],
        total: 1,
        nextCursor: null,
        hasNextPage: false,
      });
      experimentsFacade.getRunFacets.mockResolvedValue({
        counts: { all: 1, starred: 0, benchmarks: 0, trash: 0, stalled: 0 },
        devices: ['A100'],
        tags: ['vision'],
        metricKeys: ['val_acc'],
        paramKeys: ['lr'],
      });

      const first = await service.getExperimentsBootstrap('personal', 'user-1');
      expect(experimentsFacade.resolveSpaceAccess).toHaveBeenCalledWith(
        'user-1',
        'personal',
        'read',
      );
      expect(experimentsFacade.listRuns).toHaveBeenCalledWith('user-1', {
        sortBy: 'createdAt',
        sortDir: 'desc',
        limit: 100,
        offset: 0,
      });
      expect(first.data).toMatchObject({
        spaceId: 'user-1',
        runsLimit: 100,
        runs: { total: 1 },
      });
      expect(first.meta.cacheHit).toBe(false);
      expect(first.meta.partial).toBe(false);
      expect(
        redisStore.has('flux:bff:web:experiments-bootstrap:user-1:v0:100'),
      ).toBe(true);

      const cached = await service.getExperimentsBootstrap(
        'personal',
        'user-1',
      );
      expect(cached.meta.cacheHit).toBe(true);
      expect(experimentsFacade.listExperiments).toHaveBeenCalledTimes(1);

      // O(1) invalidation via epoch bump immediately routes reads to v1 without delPattern
      await bffCache.handleExperimentsChanged({ spaceId: 'user-1' });
      const afterEpochBump = await service.getExperimentsBootstrap(
        'personal',
        'user-1',
      );
      expect(afterEpochBump.meta.cacheHit).toBe(false);
      expect(experimentsFacade.listExperiments).toHaveBeenCalledTimes(2);
      expect(
        redisStore.has('flux:bff:web:experiments-bootstrap:user-1:v1:100'),
      ).toBe(true);
      expect(redisCacheMock.delPattern).not.toHaveBeenCalled();
    });

    it('rejects unauthorized requests before reading Redis and degrades runs/facets failures without caching', async () => {
      redisStore.set('flux:bff:web:experiments-bootstrap:proj-secret:v0:100', {
        data: { spaceId: 'proj-secret' },
      });
      experimentsFacade.resolveSpaceAccess.mockRejectedValueOnce(
        new ForbiddenException('Forbidden'),
      );

      await expect(
        service.getExperimentsBootstrap('proj-secret', 'intruder-1'),
      ).rejects.toThrow(ForbiddenException);
      expect(redisCacheMock.get).not.toHaveBeenCalled();

      experimentsFacade.resolveSpaceAccess.mockResolvedValue('proj-1');
      experimentsFacade.listExperiments.mockResolvedValue([]);
      experimentsFacade.listRuns.mockRejectedValueOnce(
        new Error('runs timeout'),
      );
      experimentsFacade.getRunFacets.mockResolvedValue({
        counts: { all: 0, starred: 0, benchmarks: 0, trash: 0, stalled: 0 },
        devices: [],
        tags: [],
        metricKeys: [],
        paramKeys: [],
      });

      const degraded = await service.getExperimentsBootstrap(
        'proj-1',
        'user-1',
        {
          limit: 500,
        },
      );
      expect(degraded.data.runsLimit).toBe(200);
      expect(degraded.data.runs).toEqual({
        items: [],
        total: 0,
        nextCursor: null,
        hasNextPage: false,
      });
      expect(degraded.meta.partial).toBe(true);
      expect(degraded.meta.degradedSections).toEqual(['runs']);
      expect(redisCacheMock.set).not.toHaveBeenCalled();
    });
  });
});
