import { HttpStatus } from '@nestjs/common';
import { VersionMismatchException } from '../../../src/modules/library/core/errors/domain.exception';
import { executeVersionedMutation } from '../../../src/modules/library/core/concurrency/versioned-mutation.module';

describe('executeVersionedMutation (Deep Module)', () => {
  it('applies strict-cas when version matches', async () => {
    const outcome = await executeVersionedMutation({
      aggregateType: 'LibraryItem',
      entityId: 'item-1',
      strategy: 'strict-cas',
      expectedVersion: 3,
      readSnapshot: async () => ({ version: 3, deletedAt: null }),
      applyCasWrite: async (snap) => ({
        matched: true,
        result: { version: snap.version + 1 },
      }),
    });

    expect(outcome).toEqual({
      status: 'applied',
      result: { version: 4 },
      attempts: 1,
    });
  });

  it('throws HTTP 409 VersionMismatchException on strict-cas version mismatch', async () => {
    let caught: unknown;
    try {
      await executeVersionedMutation({
        aggregateType: 'LibraryItem',
        entityId: 'item-1',
        strategy: 'strict-cas',
        expectedVersion: 2,
        readSnapshot: async () => ({ version: 3, deletedAt: null }),
        applyCasWrite: async () => ({ matched: true }),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(VersionMismatchException);
    const mismatch = caught as VersionMismatchException;
    expect(mismatch.getStatus()).toBe(HttpStatus.CONFLICT);
    expect(mismatch.currentVersion).toBe(3);
    expect(mismatch.expectedVersion).toBe(2);
  });

  it('retries merge-and-retry until CAS succeeds', async () => {
    let version = 1;
    let attempts = 0;

    const outcome = await executeVersionedMutation({
      aggregateType: 'LibraryItem',
      entityId: 'item-2',
      strategy: 'merge-and-retry',
      maxAttempts: 3,
      readSnapshot: async () => ({ version, deletedAt: null }),
      applyCasWrite: async (snap) => {
        attempts += 1;
        if (attempts < 2) {
          version += 1;
          return { matched: false };
        }
        return { matched: true, result: { version: snap.version + 1 } };
      },
    });

    expect(outcome).toEqual({
      status: 'applied',
      result: { version: 3 },
      attempts: 2,
    });
  });

  it('skips stale writes under monotonic-lww', async () => {
    const applyCasWrite = jest.fn();
    const outcome = await executeVersionedMutation({
      aggregateType: 'LibraryItemState',
      entityId: 'state-1',
      strategy: 'monotonic-lww',
      clientUpdatedAt: new Date('2026-01-01T00:00:00Z'),
      readSnapshot: async () => ({
        version: 5,
        deletedAt: null,
        clientUpdatedAt: new Date('2026-01-01T00:05:00Z'),
      }),
      applyCasWrite,
    });

    expect(outcome).toEqual({ status: 'skipped-stale', attempts: 1 });
    expect(applyCasWrite).not.toHaveBeenCalled();
  });

  it('returns skipped-deleted when entity is soft-deleted', async () => {
    const applyCasWrite = jest.fn();
    const outcome = await executeVersionedMutation({
      aggregateType: 'LibraryItem',
      entityId: 'item-deleted',
      strategy: 'merge-and-retry',
      readSnapshot: async () => ({
        version: 2,
        deletedAt: new Date('2026-01-01T00:00:00Z'),
      }),
      applyCasWrite,
    });

    expect(outcome).toEqual({ status: 'skipped-deleted', attempts: 1 });
    expect(applyCasWrite).not.toHaveBeenCalled();
  });
});
