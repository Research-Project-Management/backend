import { ThemePreference } from '@prisma/client';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import { AccessRepository } from '@/modules/ai/access/access.repository';
import { UserRepository } from '@/modules/identity/user/user.repository';

describe('Onboarding Preferences Persistence & AI Grounding Context', () => {
  it('merges nested preferences.onboarding keys without wiping existing academic role, researchFields, or citationStyle when marking tourCompleted', async () => {
    const updateMock = jest
      .fn()
      .mockImplementation(({ data }: { data: { preferences: unknown } }) =>
        Promise.resolve({
          theme: ThemePreference.system,
          locale: 'en',
          editorConfig: {},
          preferences: data.preferences,
        }),
      );

    const prisma = fromPartial<PrismaService>({
      userSettings: {
        findUnique: jest.fn().mockResolvedValue({
          userId: 'user-1',
          theme: ThemePreference.system,
          locale: 'en',
          editorConfig: {},
          preferences: {
            onboarding: {
              completed: true,
              completedAt: '2026-12-07T08:00:00.000Z',
              role: 'phd_candidate',
              researchFields: ['cs.AI', 'cs.LG'],
              citationStyle: 'ieee',
              tourPending: true,
            },
            sidebarCollapsed: false,
          },
        }),
        update: updateMock,
      },
    });

    const repo = new UserRepository(prisma);
    const result = await repo.updateUserSettings('user-1', {
      preferences: {
        onboarding: {
          completed: true,
          tourPending: false,
          tourCompleted: true,
          tourCompletedAt: '2026-12-07T08:05:00.000Z',
        },
      },
    });

    expect(result.preferences).toEqual({
      onboarding: {
        completed: true,
        completedAt: '2026-12-07T08:00:00.000Z',
        role: 'phd_candidate',
        researchFields: ['cs.AI', 'cs.LG'],
        citationStyle: 'ieee',
        tourPending: false,
        tourCompleted: true,
        tourCompletedAt: '2026-12-07T08:05:00.000Z',
      },
      sidebarCollapsed: false,
    });
  });

  it('enriches AI UserProfileContext with academicRole, researchFields, and preferredCitationStyle from user onboarding preferences', async () => {
    const prisma = fromPartial<PrismaService>({
      user: {
        findUnique: jest.fn().mockResolvedValue({
          email: 'ada@flux.edu',
          profile: {
            name: 'Dr. Ada Lovelace',
            institution: 'TDTU AI Lab',
          },
          settings: {
            preferences: {
              onboarding: {
                completed: true,
                role: 'researcher',
                researchFields: ['cs.AI', 'cs.CL'],
                citationStyle: 'springer_lncs',
              },
            },
          },
        }),
      },
    });

    const accessRepo = new AccessRepository(prisma);
    const ctx = await accessRepo.findUserProfile('user-1');

    expect(ctx).toEqual({
      name: 'Dr. Ada Lovelace',
      email: 'ada@flux.edu',
      institution: 'TDTU AI Lab',
      academicRole: 'researcher',
      researchFields: ['cs.AI', 'cs.CL'],
      preferredCitationStyle: 'springer_lncs',
    });
  });
});
