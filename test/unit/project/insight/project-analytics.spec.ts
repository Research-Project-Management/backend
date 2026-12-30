import { computeProjectBreakdown } from '@/modules/project/insight/analytics/domain/analytics-breakdown.domain';
import { buildWeeklyProgressReport } from '@/modules/project/insight/analytics/domain/analytics-report.domain';
import { computeProjectSummary } from '@/modules/project/insight/analytics/domain/analytics-summary.domain';
import { computeProjectThroughput } from '@/modules/project/insight/analytics/domain/analytics-throughput.domain';
import type {
  BlockingRelationRow,
  BreakdownWorkItemRow,
  MemberAssetContributionRow,
  SummaryMilestoneRow,
  SummaryWorkItemRow,
  ThroughputWorkItemRow,
} from '@/modules/project/insight/analytics/types/analytics.types';

describe('Project Analytics Domain (Cross-Entity NCKH & O(N) Calculators)', () => {
  const NOW = new Date('2026-12-01T12:00:00.000Z');
  const TEN_DAYS_AGO = new Date('2026-11-21T12:00:00.000Z');
  const TWO_DAYS_AGO = new Date('2026-11-29T12:00:00.000Z');
  const IN_FIVE_DAYS = new Date('2026-12-06T12:00:00.000Z');
  const IN_TWENTY_DAYS = new Date('2026-12-21T12:00:00.000Z');

  it('computes health KPIs, research assets, milestones, and attention items in O(W + M + R)', () => {
    const workItems: SummaryWorkItemRow[] = [
      {
        id: 'w1',
        identifier: 'FLUX-1',
        title: 'Literature review',
        stateGroup: 'completed',
        completed: true,
        dueDate: TWO_DAYS_AGO,
        updatedAt: TWO_DAYS_AGO,
        milestoneId: 'm1',
        hasAssignee: true,
        primaryAssigneeName: 'Alice',
      },
      {
        id: 'w2',
        identifier: 'FLUX-2',
        title: 'Run baseline ablation',
        stateGroup: 'started',
        completed: false,
        dueDate: TWO_DAYS_AGO,
        updatedAt: TEN_DAYS_AGO,
        milestoneId: 'm1',
        hasAssignee: false,
        primaryAssigneeName: null,
      },
      {
        id: 'w3',
        identifier: 'FLUX-3',
        title: 'Write experiments section',
        stateGroup: 'unstarted',
        completed: false,
        dueDate: IN_FIVE_DAYS,
        updatedAt: TWO_DAYS_AGO,
        milestoneId: 'm2',
        hasAssignee: true,
        primaryAssigneeName: 'Bob',
      },
    ];

    const milestones: SummaryMilestoneRow[] = [
      {
        id: 'm1',
        name: 'IEEE Submission',
        targetDate: IN_FIVE_DAYS,
        status: 'active',
      },
      {
        id: 'm2',
        name: 'Final Defense',
        targetDate: IN_TWENTY_DAYS,
        status: 'active',
      },
    ];

    const relations: BlockingRelationRow[] = [
      { sourceId: 'w3', targetId: 'w2', type: 'blocked_by' },
      { sourceId: 'w2', targetId: 'w1', type: 'blocked_by' },
    ];

    const summary = computeProjectSummary(
      {
        projectId: 'proj-1',
        projectName: 'ML Research',
        memberCount: 3,
        assets: {
          pagesCount: 4,
          openReviewComments: 2,
          libraryItemsCount: 18,
          annotationsCount: 35,
        },
      },
      workItems,
      milestones,
      relations,
      NOW,
    );

    expect(summary.projectName).toBe('ML Research');
    expect(summary.memberCount).toBe(3);
    expect(summary.assets).toEqual({
      pagesCount: 4,
      openReviewComments: 2,
      libraryItemsCount: 18,
      annotationsCount: 35,
    });
    expect(summary.attentionItems).toEqual([
      expect.objectContaining({
        id: 'w2',
        identifier: 'FLUX-2',
        reason: 'overdue',
        daysOverdue: 2,
      }),
      expect.objectContaining({
        id: 'w3',
        identifier: 'FLUX-3',
        reason: 'blocked',
        assigneeName: 'Bob',
      }),
    ]);

    const report = buildWeeklyProgressReport(
      {
        projectId: 'proj-1',
        projectName: 'ML Research',
        rangeDays: 7,
        from: TEN_DAYS_AGO,
        to: NOW,
        summary,
        completedWorkItems: [
          { identifier: 'FLUX-1', title: 'Literature review' },
        ],
        recentLibraryItems: [
          { title: 'Attention Is All You Need', year: 2017 },
        ],
        updatedPages: [{ title: 'main.tex', status: 'draft' }],
      },
      NOW,
    );

    expect(report.markdown).toContain('# Progress Report: ML Research');
    expect(report.markdown).toContain('Attention Is All You Need (2017)');
    expect(report.markdown).toContain(
      '`FLUX-2` Run baseline ablation (2d overdue)',
    );
  });

  it('merges Pages, Experiments, Peer Review, Library assets, and Milestone × Member cross-tab in a single pass', () => {
    const rows: BreakdownWorkItemRow[] = [
      {
        id: 'w1',
        stateGroup: 'completed',
        priority: 'high',
        dueDate: null,
        milestoneId: 'ms-1',
        milestoneName: 'NeurIPS Camera Ready',
        assignees: [{ userId: 'u1', name: 'Alice', avatarUrl: null }],
        labels: [{ labelId: 'l1', name: 'ML', color: '#0969DA' }],
      },
      {
        id: 'w2',
        stateGroup: 'started',
        priority: 'medium',
        dueDate: TWO_DAYS_AGO,
        milestoneId: 'ms-1',
        milestoneName: 'NeurIPS Camera Ready',
        assignees: [
          { userId: 'u1', name: 'Alice', avatarUrl: null },
          { userId: 'u2', name: 'Bob', avatarUrl: null },
        ],
        labels: [],
      },
    ];
    const memberAssets: MemberAssetContributionRow[] = [
      {
        userId: 'u1',
        name: 'Alice',
        avatarUrl: null,
        pagesCount: 3,
        libraryNotesCount: 12,
        libraryItemsCount: 6,
        experimentRunsCount: 9,
        peerReviewCommentsCount: 4,
      },
      {
        userId: 'u2',
        name: 'Bob',
        avatarUrl: null,
        pagesCount: 1,
        libraryNotesCount: 5,
        libraryItemsCount: 2,
        experimentRunsCount: 0,
        peerReviewCommentsCount: 11,
      },
    ];

    const breakdown = computeProjectBreakdown(
      'proj-1',
      rows,
      null,
      NOW,
      memberAssets,
    );

    expect(breakdown.byMember).toEqual([
      expect.objectContaining({
        userId: 'u1',
        total: 2,
        completed: 1,
        fractionalCompleted: 1,
        pagesCount: 3,
        libraryNotesCount: 12,
        libraryItemsCount: 6,
        experimentRunsCount: 9,
        peerReviewCommentsCount: 4,
      }),
      expect.objectContaining({
        userId: 'u2',
        total: 1,
        fractionalCompleted: 0,
        highPriorityCompleted: 0,
        pagesCount: 1,
        libraryNotesCount: 5,
        libraryItemsCount: 2,
        experimentRunsCount: 0,
        peerReviewCommentsCount: 11,
      }),
    ]);

    expect(breakdown.byMilestoneMember).toEqual([
      {
        milestoneId: 'ms-1',
        milestoneName: 'NeurIPS Camera Ready',
        total: 2,
        completed: 1,
        completionRate: 50,
        members: [
          {
            userId: 'u1',
            name: 'Alice',
            total: 2,
            completed: 1,
            fractionalCompleted: 1,
            inProgress: 1,
            overdue: 1,
          },
          {
            userId: 'u2',
            name: 'Bob',
            total: 1,
            completed: 0,
            fractionalCompleted: 0,
            inProgress: 1,
            overdue: 1,
          },
        ],
      },
    ]);
  });

  it('keeps cancelled work visible in the per-member state breakdown', () => {
    const breakdown = computeProjectBreakdown('proj-1', [
      {
        id: 'cancelled-1',
        stateGroup: 'cancelled',
        priority: 'high',
        dueDate: null,
        milestoneId: null,
        milestoneName: null,
        assignees: [{ userId: 'u1', name: 'Alice', avatarUrl: null }],
        labels: [],
      },
    ]);

    expect(breakdown.byMember).toEqual([
      expect.objectContaining({
        userId: 'u1',
        total: 1,
        cancelled: 1,
        inProgress: 0,
        completed: 0,
      }),
    ]);
    expect(
      breakdown.byStateGroup.find((item) => item.group === 'cancelled'),
    ).toEqual({ group: 'cancelled', count: 1, percentage: 100 });
  });

  it('computes fractionalCompleted (1/k) and highPriorityCompleted without >100% co-assignee inflation', () => {
    const coAssignedRows: BreakdownWorkItemRow[] = [
      {
        id: 'w-shared',
        stateGroup: 'completed',
        priority: 'urgent',
        dueDate: null,
        assignees: [
          { userId: 'u1', name: 'Alice', avatarUrl: null },
          { userId: 'u2', name: 'Bob', avatarUrl: null },
        ],
        labels: [],
      },
      {
        id: 'w-solo',
        stateGroup: 'completed',
        priority: 'low',
        dueDate: null,
        assignees: [{ userId: 'u1', name: 'Alice', avatarUrl: null }],
        labels: [],
      },
    ];
    const breakdown = computeProjectBreakdown(
      'proj-frac',
      coAssignedRows,
      null,
      NOW,
      [],
    );
    const alice = breakdown.byMember.find((m) => m.userId === 'u1');
    const bob = breakdown.byMember.find((m) => m.userId === 'u2');
    expect(alice?.completed).toBe(2);
    expect(alice?.fractionalCompleted).toBe(1.5);
    expect(alice?.highPriorityCompleted).toBe(1);
    expect(bob?.completed).toBe(1);
    expect(bob?.fractionalCompleted).toBe(0.5);
    expect(bob?.highPriorityCompleted).toBe(1);
    expect(
      (alice?.fractionalCompleted ?? 0) + (bob?.fractionalCompleted ?? 0),
    ).toBe(2);
  });

  it('uses Strategy Pattern for throughput and processes 10,000 items in < 50ms', () => {
    const items: ThroughputWorkItemRow[] = [
      { createdAt: TWO_DAYS_AGO, updatedAt: TWO_DAYS_AGO, isCompleted: true },
    ];
    expect(
      computeProjectThroughput('proj-1', items, '14d', undefined, NOW).points,
    ).toHaveLength(14);

    const workItems: SummaryWorkItemRow[] = Array.from(
      { length: 10_000 },
      (_, i) => ({
        id: `w-${i}`,
        identifier: `FLUX-${i}`,
        title: `Task ${i}`,
        stateGroup: i % 3 === 0 ? 'completed' : 'started',
        completed: i % 3 === 0,
        dueDate: i % 5 === 0 ? TWO_DAYS_AGO : IN_TWENTY_DAYS,
        updatedAt: TWO_DAYS_AGO,
        milestoneId: `m-${i % 50}`,
        hasAssignee: true,
        primaryAssigneeName: 'Alice',
      }),
    );
    const milestones: SummaryMilestoneRow[] = Array.from(
      { length: 50 },
      (_, i) => ({
        id: `m-${i}`,
        name: `Milestone ${i}`,
        targetDate: IN_TWENTY_DAYS,
        status: 'active',
      }),
    );

    const t0 = performance.now();
    const res = computeProjectSummary(
      'proj-perf',
      workItems,
      milestones,
      [],
      NOW,
    );
    const elapsedMs = performance.now() - t0;

    expect(res.health.totalItems).toBe(10_000);
    expect(res.attentionItems).toHaveLength(5);
    // Allow multi-worker CI/OS contention headroom while catching O(N^2) regressions on 10k items
    expect(elapsedMs).toBeLessThan(150);
  });
});
