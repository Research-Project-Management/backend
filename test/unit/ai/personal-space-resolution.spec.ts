import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import { AccessRepository } from '@/modules/ai/access/access.repository';
import { SpaceAccessService } from '@/modules/ai/access/services/space.service';

describe('AI personal space resolution', () => {
  it('provisions a real space instead of using the user id as a foreign key', async () => {
    const userId = '01a2a13f-f7ad-748d-a863-d7e5e4ef0733';
    const personalSpaceId = userId;
    const findFirst = jest.fn().mockResolvedValue(null);
    const upsert = jest.fn().mockResolvedValue({ id: personalSpaceId });
    const repo = new AccessRepository(
      fromPartial<PrismaService>({
        space: { findFirst, upsert },
      }),
    );

    const resolved = await new SpaceAccessService(repo).resolveSpace(userId);

    expect(resolved).toEqual({
      spaceId: personalSpaceId,
      spaceType: 'personal',
      projectId: null,
      projectRole: null,
    });
    expect(upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: userId },
        create: { id: userId, type: 'personal', ownerUserId: userId },
      }),
    );
  });

  it('reuses the existing owner-bound personal space', async () => {
    const userId = '01a2a13f-f7ad-748d-a863-d7e5e4ef0733';
    const personalSpaceId = userId;
    const findFirst = jest.fn().mockResolvedValue({ id: personalSpaceId });
    const upsert = jest.fn();
    const repo = new AccessRepository(
      fromPartial<PrismaService>({
        space: { findFirst, upsert },
      }),
    );

    await expect(
      new SpaceAccessService(repo).resolveSpace(userId),
    ).resolves.toMatchObject({
      spaceId: personalSpaceId,
      projectId: null,
    });
    expect(upsert).not.toHaveBeenCalled();
  });
});
