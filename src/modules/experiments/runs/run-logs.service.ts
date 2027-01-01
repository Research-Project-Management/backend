import type { EventEmitter2 } from '@nestjs/event-emitter';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import type { RunRepository } from './run.repository';

export async function appendRunLogs(
  repo: RunRepository,
  events: EventEmitter2 | undefined,
  spaceId: string,
  runId: string,
  entries: ReadonlyArray<{ level?: string; message: string }>,
): Promise<{ count: number }> {
  const cleaned = entries.map((entry) => ({
    level: entry.level ?? 'info',
    message: entry.message,
  }));
  let res: { count: number };
  let insertedRows: Array<{ seq: number; level: string; message: string }>;

  if (typeof repo.appendLogsAtomically === 'function') {
    const atomicRes = await repo.appendLogsAtomically(runId, cleaned);
    res = { count: atomicRes.count };
    insertedRows = atomicRes.rows;
  } else {
    const startSeq = await repo.getNextLogSeq(runId);
    const normalizedEntries = cleaned.map((entry, idx) => ({
      runId,
      seq: startSeq + idx,
      level: entry.level,
      message: entry.message,
    }));
    res = await repo.appendLogs(normalizedEntries);
    insertedRows = normalizedEntries;
  }

  if (typeof repo.touchHeartbeat === 'function') {
    await repo.touchHeartbeat(runId);
  }
  if (insertedRows.length > 0) {
    const createdAt = new Date().toISOString();
    events?.emit(EXPERIMENTS_DOMAIN_EVENTS.RUN_LOGS_APPENDED, {
      spaceId,
      runId,
      entries: insertedRows.map((e) => ({
        seq: e.seq,
        level: e.level,
        message: e.message,
        createdAt,
      })),
    });
  }
  return res;
}
