import { assembleProjectOverview } from '@/modules/project/insight/overview/domain/overview.mapper';

describe('Project Overview Domain Mapper', () => {
  const NOW = new Date('2026-12-01T12:00:00.000Z');

  it('assembles project charter, normalized status update, sorted contributors, and recent assets', () => {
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
      latestUpdate: {
        id: 'upd-1',
        status: 'at_risk',
        message: 'Waiting on GPU cluster allocation.',
        createdAt: NOW,
        authorId: 'u1',
        authorName: 'Dr. Nguyen',
        authorAvatar: null,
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
    });

    expect(result.project.identifier).toBe('FLUX');
    expect(result.project.startDate).toBe('2026-09-01');
    expect(result.latestUpdate?.status).toBe('at_risk');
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
