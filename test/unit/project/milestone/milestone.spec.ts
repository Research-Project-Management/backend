import { BadRequestException, NotFoundException } from '@nestjs/common';
import { MilestoneStatus } from '@prisma/client';
import { fromPartial } from '@total-typescript/shoehorn';
import { MilestoneProgressVO } from '@/modules/project/milestone/domain/milestone.progress';
import { milestoneStatusPolicy } from '@/modules/project/milestone/domain/milestone.policy';
import { MilestoneRepository } from '@/modules/project/milestone/milestone.repository';
import { MilestoneService } from '@/modules/project/milestone/milestone.service';
import type {
  MilestoneDetail,
  MilestoneWithProgress,
} from '@/modules/project/milestone/types/milestone.types';

describe('MilestoneService', () => {
  const PROJ_ID = '01920b92-4444-7444-8444-444444444444';
  const USER_ID = '01920b92-1111-7111-8111-111111111111';

  const sampleMilestone: MilestoneWithProgress = {
    id: 'ms-1',
    spaceId: PROJ_ID,
    name: 'Proposal Submission',
    description: 'Submit proposal',
    targetDate: new Date('2026-12-15'),
    status: MilestoneStatus.active,
    sequence: 0,
    createdById: USER_ID,
    createdAt: new Date('2026-11-30'),
    updatedAt: new Date('2026-11-30'),
    progress: { totalItems: 4, completedItems: 2, completionPercentage: 50 },
  };

  const sampleDetail: MilestoneDetail = {
    ...sampleMilestone,
    workItems: [],
  };

  let repo: jest.Mocked<MilestoneRepository>;
  let service: MilestoneService;

  beforeEach(() => {
    repo = fromPartial<jest.Mocked<MilestoneRepository>>({
      findAllByProject: jest.fn().mockResolvedValue([sampleMilestone]),
      findById: jest.fn().mockResolvedValue(sampleDetail),
      nextSequence: jest.fn().mockResolvedValue(1),
      create: jest.fn().mockResolvedValue(sampleMilestone),
      update: jest.fn().mockResolvedValue({
        ...sampleMilestone,
        status: MilestoneStatus.completed,
      }),
      delete: jest.fn().mockResolvedValue(undefined),
    });
    service = new MilestoneService(repo);
  });

  it('lists milestones with total count', async () => {
    const res = await service.list(PROJ_ID);
    expect(res.total).toBe(1);
    expect(res.milestones[0].progress.completionPercentage).toBe(50);
  });

  it('creates milestone with auto-incremented sequence and trimmed fields', async () => {
    await service.create(PROJ_ID, USER_ID, {
      name: '  Experiment Freeze  ',
      description: '  Lock results  ',
      targetDate: '2026-12-20',
    });

    expect(repo.nextSequence).toHaveBeenCalledWith(PROJ_ID);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: PROJ_ID,
        name: 'Experiment Freeze',
        description: 'Lock results',
        sequence: 1,
        createdById: USER_ID,
      }),
    );
  });

  it('creates milestone inside a personal space when spaceId matches userId', async () => {
    const ensurePersonalSpace = jest.fn().mockResolvedValue(undefined);
    repo.ensurePersonalSpace = ensurePersonalSpace;
    repo.create.mockResolvedValueOnce({
      ...sampleMilestone,
      spaceId: USER_ID,
    });

    const created = await service.create(USER_ID, USER_ID, {
      name: 'Personal Thesis Draft',
    });

    expect(ensurePersonalSpace).toHaveBeenCalledWith(USER_ID);
    expect(repo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        spaceId: USER_ID,
        name: 'Personal Thesis Draft',
      }),
    );
    expect(created.spaceId).toBe(USER_ID);
  });

  it('throws NotFoundException when milestone does not exist', async () => {
    repo.findById.mockResolvedValueOnce(null);
    await expect(service.findById(PROJ_ID, 'missing')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('updates and deletes an existing milestone', async () => {
    const updated = await service.update(PROJ_ID, 'ms-1', {
      status: MilestoneStatus.completed,
    });
    expect(updated.status).toBe(MilestoneStatus.completed);

    const removed = await service.remove(PROJ_ID, 'ms-1');
    expect(removed).toEqual({ deleted: true, id: 'ms-1' });
    expect(repo.delete).toHaveBeenCalledWith('ms-1');
  });

  it('enforces valid milestone status transitions via MilestoneStatusPolicy', async () => {
    expect(
      milestoneStatusPolicy.canTransition(
        MilestoneStatus.completed,
        MilestoneStatus.cancelled,
      ),
    ).toBe(false);

    repo.findById.mockResolvedValueOnce({
      ...sampleDetail,
      status: MilestoneStatus.completed,
    });
    await expect(
      service.update(PROJ_ID, 'ms-1', { status: MilestoneStatus.cancelled }),
    ).rejects.toThrow(BadRequestException);
  });

  it('computes progress accurately via MilestoneProgressVO', () => {
    const progress = MilestoneProgressVO.fromWorkItems([
      { completed: true },
      { completed: true },
      { completed: false },
    ]);
    expect(progress.toJSON()).toEqual({
      totalItems: 3,
      completedItems: 2,
      completionPercentage: 67,
    });
    expect(progress.isComplete()).toBe(false);
  });
});
