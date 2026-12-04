import { VersionMismatchException } from '../errors/domain.exception';

export type ConflictResolutionStrategy =
  | 'strict-cas'
  | 'merge-and-retry'
  | 'monotonic-lww';

export interface VersionedSnapshot {
  version: number;
  deletedAt?: Date | null;
  clientUpdatedAt?: Date | null;
}

export interface VersionedMutationCommand<TSnapshot extends VersionedSnapshot, TResult> {
  aggregateType: string;
  entityId: string;
  strategy: ConflictResolutionStrategy;
  expectedVersion?: number;
  clientUpdatedAt?: Date;
  maxAttempts?: number;
  readSnapshot: () => Promise<TSnapshot | null>;
  applyCasWrite: (snapshot: TSnapshot) => Promise<{ matched: boolean; result?: TResult }>;
}

export interface VersionedMutationResult<TResult> {
  status: 'applied' | 'skipped-stale' | 'skipped-deleted';
  result?: TResult;
  attempts: number;
}

/**
 * Deep Module for MVCC versioned mutations across the Library bounded context.
 *
 * Encapsulates CAS retry loops, soft-delete guards, monotonic LWW checks, and
 * standardized HTTP 409 Conflict (VersionMismatchException) reporting behind a
 * single narrow interface.
 */
export async function executeVersionedMutation<
  TSnapshot extends VersionedSnapshot,
  TResult,
>(
  cmd: VersionedMutationCommand<TSnapshot, TResult>,
): Promise<VersionedMutationResult<TResult>> {
  const maxAttempts =
    cmd.strategy === 'merge-and-retry' ? Math.max(1, cmd.maxAttempts ?? 3) : 1;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const snapshot = await cmd.readSnapshot();
    if (!snapshot || snapshot.deletedAt != null) {
      return { status: 'skipped-deleted', attempts: attempt };
    }

    if (
      cmd.strategy === 'monotonic-lww' &&
      cmd.clientUpdatedAt &&
      snapshot.clientUpdatedAt &&
      cmd.clientUpdatedAt.getTime() < snapshot.clientUpdatedAt.getTime()
    ) {
      return { status: 'skipped-stale', attempts: attempt };
    }

    if (
      cmd.strategy === 'strict-cas' &&
      cmd.expectedVersion !== undefined &&
      snapshot.version !== cmd.expectedVersion
    ) {
      throw new VersionMismatchException({
        aggregateType: cmd.aggregateType,
        entityId: cmd.entityId,
        currentVersion: snapshot.version,
        expectedVersion: cmd.expectedVersion,
      });
    }

    const writeOutcome = await cmd.applyCasWrite(snapshot);
    if (writeOutcome.matched) {
      return {
        status: 'applied',
        result: writeOutcome.result,
        attempts: attempt,
      };
    }

    if (cmd.strategy === 'strict-cas') {
      throw new VersionMismatchException({
        aggregateType: cmd.aggregateType,
        entityId: cmd.entityId,
        currentVersion: snapshot.version,
        expectedVersion: cmd.expectedVersion ?? snapshot.version,
      });
    }

    if (cmd.strategy === 'monotonic-lww') {
      return { status: 'skipped-stale', attempts: attempt };
    }
  }

  throw new VersionMismatchException({
    aggregateType: cmd.aggregateType,
    entityId: cmd.entityId,
    message: `Version conflict persisted after ${maxAttempts} merge-and-retry attempts on ${cmd.aggregateType} (${cmd.entityId}).`,
  });
}
