import {
  BadRequestException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import { SpaceScopeService } from '@/core/space/space-scope.service';

describe('SpaceScopeService canonical context seam', () => {
  const userId = '11111111-1111-4111-8111-111111111111';
  const personalSpace = {
    id: userId,
    type: 'personal' as const,
    ownerUserId: userId,
  };

  it('rejects legacy personal aliases at the canonical context boundary', async () => {
    const upsert = jest.fn().mockResolvedValue(personalSpace);
    const findUnique = jest.fn().mockResolvedValue(personalSpace);
    const service = new SpaceScopeService(
      fromPartial<PrismaService>({
        space: { upsert, findUnique },
      }),
    );

    await expect(service.resolveContext('personal', userId)).rejects.toThrow(
      BadRequestException,
    );
    expect(upsert).not.toHaveBeenCalled();
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('rejects malformed space identifiers before Prisma can emit P2007', async () => {
    const findUnique = jest.fn();
    const service = new SpaceScopeService(
      fromPartial<PrismaService>({ space: { findUnique } }),
    );

    await expect(
      service.resolveContext('not-a-uuid', userId),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findUnique).not.toHaveBeenCalled();
  });

  it('maps missing and foreign personal spaces to stable HTTP errors', async () => {
    const findUnique = jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({
        id: '22222222-2222-4222-8222-222222222222',
        type: 'personal',
        projectId: null,
        ownerUserId: '33333333-3333-4333-8333-333333333333',
      });
    const service = new SpaceScopeService(
      fromPartial<PrismaService>({ space: { findUnique } }),
    );

    await expect(
      service.resolveContext('22222222-2222-4222-8222-222222222222', userId),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.resolveContext('22222222-2222-4222-8222-222222222222', userId),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('resolves the owning space for entity-scoped endpoints', async () => {
    const prisma = fromPartial<PrismaService>({
      workItem: {
        findUnique: jest.fn().mockResolvedValue({
          spaceId: '22222222-2222-4222-8222-222222222222',
        }),
      },
      space: {
        findUnique: jest.fn().mockResolvedValue({
          id: '22222222-2222-4222-8222-222222222222',
          type: 'project',
          projectId: '33333333-3333-4333-8333-333333333333',
          ownerUserId: null,
        }),
      },
    });
    const service = new SpaceScopeService(prisma);

    await expect(
      service.resolveWorkItemContext(
        '44444444-4444-4444-8444-444444444444',
        userId,
      ),
    ).resolves.toEqual({
      spaceId: '22222222-2222-4222-8222-222222222222',
      spaceType: 'project',
      projectId: '33333333-3333-4333-8333-333333333333',
    });
  });
});
