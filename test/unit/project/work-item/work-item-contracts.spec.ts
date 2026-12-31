import { BadRequestException, NotFoundException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import { AnalyticsRepository } from '@/modules/project/insight/analytics/repositories/analytics.repository';
import { computeProjectSummary } from '@/modules/project/insight/analytics/domain/analytics-summary.domain';
import type { SummaryWorkItemRow } from '@/modules/project/insight/analytics/types/analytics.types';
import { CommentRepository } from '@/modules/project/work-item/comment/comment.repository';
import { CommentService } from '@/modules/project/work-item/comment/comment.service';
import { normalizeLabelSubsystemType } from '@/modules/project/work-item/label/label.repository';
import {
  assertValidParentLabelRecord,
  isPersonalLabelSpaceId,
  normalizeRequestedLabelType,
} from '@/modules/project/work-item/label/utils/label.helper';
import { computeReorderedStates } from '@/modules/project/work-item/state/utils/state.util';
import type { WorkItemState } from '@/modules/project/work-item/state/types/state.types';

describe('Work-Item Contracts, Security Invariants & Top-5 Analytics', () => {
  describe('Analytics breakdown resilience', () => {
    it('treats a null labelAssignments relation as an empty label list', async () => {
      const prisma = fromPartial<PrismaService>({
        workItem: {
          findMany: jest.fn().mockResolvedValue([
            {
              id: 'work-item-1',
              priority: 'medium',
              dueDate: null,
              milestoneId: null,
              milestone: null,
              state: { group: 'unstarted' },
              assignee: null,
              assignees: [],
              labelAssignments: null,
            },
          ]),
        },
      });

      const rows = await new AnalyticsRepository(prisma).findBreakdownWorkItems(
        'space-1',
      );

      expect(rows).toEqual([
        expect.objectContaining({
          id: 'work-item-1',
          labels: [],
          assignees: [],
        }),
      ]);
    });
  });

  describe('Label helpers (type normalization & scope validation)', () => {
    it('normalizes subsystem label types while preserving hierarchy keywords', () => {
      expect(
        normalizeRequestedLabelType('work-item', normalizeLabelSubsystemType),
      ).toBe('work_item');
      expect(
        normalizeRequestedLabelType('libraries', normalizeLabelSubsystemType),
      ).toBe('library');
      expect(
        normalizeRequestedLabelType('root', normalizeLabelSubsystemType),
      ).toBe('root');
      expect(
        normalizeRequestedLabelType(undefined, normalizeLabelSubsystemType),
      ).toBeUndefined();
    });

    it('detects personal vs project label spaceIds accurately', () => {
      expect(isPersonalLabelSpaceId(undefined, 'user-1')).toBe(true);
      expect(isPersonalLabelSpaceId('user-1', 'user-1')).toBe(true);
      expect(isPersonalLabelSpaceId('proj-abc', 'user-1')).toBe(false);
    });

    it('enforces single-level parent label ownership rules', () => {
      expect(() =>
        assertValidParentLabelRecord(null, { scope: 'personal', userId: 'u1' }),
      ).toThrow(NotFoundException);

      expect(() =>
        assertValidParentLabelRecord(
          { id: 'lbl-1', spaceId: 'proj-other', createdById: 'u2' },
          { scope: 'project', spaceId: 'proj-1' },
        ),
      ).toThrow(BadRequestException);

      expect(() =>
        assertValidParentLabelRecord(
          { id: 'lbl-child', spaceId: 'proj-1', parentId: 'lbl-root' },
          { scope: 'project', spaceId: 'proj-1' },
        ),
      ).toThrow(BadRequestException);
    });
  });

  describe('Comment reaction toggling safety', () => {
    it('safely handles array reactions, prototype keys, and clears empty reaction entries', async () => {
      let storedReactions: unknown = [];
      const txMock = {
        workItemComment: {
          findUnique: jest.fn(async () => ({
            id: 'c-1',
            workItemId: 'w-1',
            createdById: 'u-1',
            content: 'Check ablations',
            reactions: storedReactions,
            createdBy: {
              id: 'u-1',
              name: 'Alice',
              email: 'alice@example.com',
              avatar: null,
            },
          })),
          update: jest.fn(
            async (args: { data: { reactions: Record<string, string[]> } }) => {
              storedReactions = args.data.reactions;
              return {
                id: 'c-1',
                workItemId: 'w-1',
                createdById: 'u-1',
                content: 'Check ablations',
                reactions: args.data.reactions,
                createdBy: {
                  id: 'u-1',
                  name: 'Alice',
                  email: 'alice@example.com',
                  avatar: null,
                },
              };
            },
          ),
        },
      };

      const prisma = fromPartial<PrismaService>({
        $transaction: jest.fn(
          async (cb: (tx: typeof txMock) => Promise<unknown>) => cb(txMock),
        ),
      });
      const repo = new CommentRepository(prisma);
      const service = new CommentService(repo);

      const added = await service.reactToComment('c-1', 'u-2', {
        emoji: 'constructor',
      });
      expect(added.comment.reactions).toEqual({ constructor: ['u-2'] });

      const removed = await service.reactToComment('c-1', 'u-2', {
        emoji: 'constructor',
      });
      expect(removed.comment.reactions).toEqual({});
    });
  });

  describe('Work-item state reordering invariants', () => {
    const baseStates: WorkItemState[] = [
      {
        id: 's-todo',
        name: 'To Do',
        color: '#94a3b8',
        group: 'unstarted',
        sequence: 1000,
        isDefault: true,
      },
      {
        id: 's-done',
        name: 'Done',
        color: '#22c55e',
        group: 'completed',
        sequence: 2000,
        isDefault: false,
      },
    ];

    it('tracks completedTransitions and keeps omitted states in monotonic sequence', () => {
      const result = computeReorderedStates(baseStates, [
        { id: 's-done', group: 'started', name: 'Review' },
      ]);

      expect(result.completedTransitions).toEqual([
        { id: 's-done', isCompleted: false },
      ]);
      expect(result.reordered.map((s) => [s.id, s.sequence])).toEqual([
        ['s-done', 1000],
        ['s-todo', 2000],
      ]);
    });

    it('rejects duplicate state names case-insensitively', () => {
      expect(() =>
        computeReorderedStates(baseStates, [{ id: 's-done', name: 'to do' }]),
      ).toThrow(BadRequestException);
    });
  });

  describe('Project summary bounded top-5 attention ranking', () => {
    it('selects exact top 5 items ordered by daysOverdue desc, overdue before blocked, then title asc', () => {
      const now = new Date('2026-12-10T12:00:00.000Z');
      const dayMs = 86_400_000;
      const makeRow = (
        id: string,
        title: string,
        dueOffsetDays: number | null,
      ): SummaryWorkItemRow => ({
        id,
        identifier: `FLUX-${id}`,
        title,
        stateGroup: 'started',
        completed: false,
        dueDate:
          dueOffsetDays === null
            ? null
            : new Date(now.getTime() + dueOffsetDays * dayMs),
        updatedAt: now,
        milestoneId: null,
        hasAssignee: true,
        primaryAssigneeName: 'Alice',
      });

      const workItems: SummaryWorkItemRow[] = [
        makeRow('1', 'Zebra 2d', -2),
        makeRow('2', 'Alpha 2d', -2),
        makeRow('3', 'Overdue 5d', -5),
        makeRow('4', 'Overdue 1d', -1),
        makeRow('5', 'Beta 2d', -2),
        makeRow('6', 'Blocked B', 10),
        makeRow('7', 'Blocked A', 10),
      ];

      const summary = computeProjectSummary(
        'proj-1',
        workItems,
        [],
        [
          { sourceId: '6', targetId: '3', type: 'blocked_by' },
          { sourceId: '7', targetId: '3', type: 'blocked_by' },
        ],
        now,
      );

      expect(summary.attentionItems.map((i) => i.title)).toEqual([
        'Overdue 5d',
        'Alpha 2d',
        'Beta 2d',
        'Zebra 2d',
        'Overdue 1d',
      ]);
    });
  });
});
