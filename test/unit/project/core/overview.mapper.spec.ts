import { assembleProjectOverview } from '@/modules/project/insight/overview/domain/overview.mapper';

describe('Project Overview Domain Mapper', () => {
  const NOW = new Date('2026-12-01T12:00:00.000Z');

  it('assembles project charter, aggregate summaries, sorted contributors, and recent assets', () => {
    const result = assembleProjectOverview({
      project: {
        id: 'proj-1',
        name: 'Flux Research',
        identifier: 'FLUX',
        description: '## Objective\nOptimize transformer training.',
        institution: 'TDTU',
        startDate: new Date('2026-09-01T00:00:00.000Z'),
        targetDate: new Date('2027-03-01T00:00:00.000Z'),
        createdAt: NOW,
        updatedAt: NOW,
      },
      members: [
        { userId: 'u2', name: 'Bob', avatarUrl: null, role: 'contributor' },
        { userId: 'u1', name: 'Dr. Nguyen', avatarUrl: null, role: 'owner' },
        { userId: 'u3', name: 'Alice', avatarUrl: null, role: 'coordinator' },
      ],
      recentPages: [
        { id: 'p1', title: 'main.tex', status: 'draft', updatedAt: NOW },
      ],
      recentLibraryItems: [
        {
          id: 'l1',
          title: 'Attention Is All You Need',
          year: 2017,
          firstAuthor: 'Vaswani',
          createdAt: NOW,
        },
      ],
      milestoneFocus: [
        {
          id: 'ms-1',
          name: 'Baseline evaluation',
          targetDate: new Date('2026-12-15T00:00:00.000Z'),
          status: 'active',
          workItems: [{ completed: true }, { completed: false }],
        },
      ],
      latestProjectUpdate: {
        id: 'update-1',
        message: 'Baseline evaluation is progressing as planned.',
        createdAt: NOW,
        createdBy: { profile: { name: 'Dr. Nguyen', avatar: null } },
      },
      summary: {
        workItems: { total: 8, completed: 3, overdue: 1 },
        milestones: { total: 2, active: 1, completed: 1, overdue: 0 },
        experiments: { total: 4, runs: 9, completedRuns: 7, failedRuns: 1 },
      },
    });

    expect(result.project.identifier).toBe('FLUX');
    expect(result.project.startDate).toBe('2026-09-01');
    expect(result.workItems.completed).toBe(3);
    expect(result.experiments.runs).toBe(9);
    expect(result.milestoneFocus[0]).toMatchObject({
      name: 'Baseline evaluation',
      totalWorkItems: 2,
      completedWorkItems: 1,
    });
    expect(result.latestProjectUpdate?.message).toBe(
      'Baseline evaluation is progressing as planned.',
    );
    expect(result.members.map((m) => m.role)).toEqual([
      'owner',
      'coordinator',
      'contributor',
    ]);
    expect(result.recentPages).toHaveLength(1);
    expect(result.recentLibraryItems[0]?.title).toBe(
      'Attention Is All You Need',
    );
  });
});
