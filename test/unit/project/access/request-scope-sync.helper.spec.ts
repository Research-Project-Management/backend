import { ForbiddenException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { PERSONAL_SPACE_ALIASES, type PrismaService } from '@/core';
import { resolveSingleContextHint } from '@/modules/project/project/access/resolvers/request-scope-sync.helper';

describe('resolveSingleContextHint', () => {
  const userId = 'e0000000-0000-4000-8000-000000000009';

  it('rejects stringified undefined and null context literals with 403 ACCESS_DENIED without DB lookup', async () => {
    const mockFindFirst = jest.fn();
    const prisma = fromPartial<PrismaService>({
      project: { findFirst: mockFindFirst },
    });

    for (const invalidLiteral of ['undefined', 'null', 'UNDEFINED', 'Null']) {
      let caught: unknown;
      try {
        await resolveSingleContextHint(prisma, userId, invalidLiteral);
      } catch (err) {
        caught = err;
      }

      expect(caught).toBeInstanceOf(ForbiddenException);
      expect((caught as ForbiddenException).getResponse()).toMatchObject({
        statusCode: 403,
        code: 'ACCESS_DENIED',
      });
    }

    expect(mockFindFirst).not.toHaveBeenCalled();
    expect(PERSONAL_SPACE_ALIASES.has('undefined')).toBe(false);
    expect(PERSONAL_SPACE_ALIASES.has('null')).toBe(false);
  });

  it('continues resolving intentional personal space aliases to currentUserId', async () => {
    const prisma = fromPartial<PrismaService>({
      project: { findFirst: jest.fn() },
    });

    for (const alias of ['personal', 'me']) {
      await expect(
        resolveSingleContextHint(prisma, userId, alias),
      ).resolves.toEqual({
        provided: true,
        isPersonal: true,
        spaceId: userId,
      });
    }
  });
});
