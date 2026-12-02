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
      { id: 'm1', name: 'IEEE Submission', targetDate: IN_FIVE_DAYS, status: 'active' },
      { id: 'm2', name: 'Final Defense', targetDate: IN_TWENTY_DAYS, status: 'active' },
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
        completedWorkItems: [{ identifier: 'FLUX-1', title: 'Literature review' }],
        recentLibraryItems: [{ title: 'Attention Is All You Need', year: 2017 }],
        updatedPages: [{ title: 'main.tex', status: 'draft' }],
      },
      NOW,
    );

    expect(report.markdown).toContain('# Progress Report: ML Research');
    expect(report.markdown).toContain('Attention Is All You Need (2017)');
    expect(report.markdown).toContain('`FLUX-2` Run baseline ablation (2d overdue)');
  });

  it('merges Pages and Library annotations into per-member contribution breakdown', () => {
    const rows: BreakdownWorkItemRow[] = [
      {
        id: 'w1',
        stateGroup: 'completed',
        priority: 'high',
        dueDate: null,
        assignees: [{ userId: 'u1', name: 'Alice', avatarUrl: null }],
        labels: [{ labelId: 'l1', name: 'ML', color: '#0969DA' }],
      },
    ];
    const memberAssets: MemberAssetContributionRow[] = [
      {
        userId: 'u1',
        name: 'Alice',
        avatarUrl: null,
        pagesCount: 3,
        libraryNotesCount: 12,
      },
      {
        userId: 'u2',
        name: 'Bob',
        avatarUrl: null,
        pagesCount: 1,
        libraryNotesCount: 5,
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
        total: 1,
        completed: 1,
        pagesCount: 3,
        libraryNotesCount: 12,
      }),
      expect.objectContaining({
        userId: 'u2',
        total: 0,
        pagesCount: 1,
        libraryNotesCount: 5,
      }),
    ]);
  });

  it('uses Strategy Pattern for throughput and processes 10,000 items in < 50ms', () => {
    const items: ThroughputWorkItemRow[] = [
      { createdAt: TWO_DAYS_AGO, updatedAt: TWO_DAYS_AGO, isCompleted: true },
    ];
    expect(
      computeProjectThroughput('proj-1', items, '14d', undefined, NOW).points,
    ).toHaveLength(14);

    const workItems: SummaryWorkItemRow[] = Array.from({ length: 10_000 }, (_, i) => ({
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
    }));
    const milestones: SummaryMilestoneRow[] = Array.from({ length: 50 }, (_, i) => ({
      id: `m-${i}`,
      name: `Milestone ${i}`,
      targetDate: IN_TWENTY_DAYS,
      status: 'active',
    }));

    const t0 = performance.now();
    const res = computeProjectSummary('proj-perf', workItems, milestones, [], NOW);
    const elapsedMs = performance.now() - t0;

    expect(res.health.totalItems).toBe(10_000);
    expect(res.attentionItems).toHaveLength(5);
    expect(elapsedMs).toBeLessThan(50);
  });
});
