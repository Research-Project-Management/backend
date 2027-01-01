import type { Logger } from '@nestjs/common';
import type { YjsSizeTrackedSession } from './util';

const formatErr = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

export function scheduleDocFlush(
  logger: Logger,
  spaceId: string,
  docId: string,
  session: YjsSizeTrackedSession,
  maxFlushDelayMs: number,
  flushDebounceMs: number,
  flushDoc: (spaceId: string, docId: string) => Promise<unknown>,
): void {
  const now = Date.now();
  session.lastActiveAt = now;
  if (!session.firstUnflushedAt) session.firstUnflushedAt = now;

  const flush = (kind: string): void => {
    flushDoc(spaceId, docId).catch((err: unknown) => {
      logger.warn(
        `${kind} flush failed for ${spaceId}:${docId}: ${formatErr(err)}`,
      );
    });
  };
  if (now - session.firstUnflushedAt >= maxFlushDelayMs) {
    if (session.flushTimeout) clearTimeout(session.flushTimeout);
    session.flushTimeout = undefined;
    flush('Bounded');
    return;
  }

  if (session.flushTimeout) clearTimeout(session.flushTimeout);
  session.flushTimeout = setTimeout(() => flush('Debounced'), flushDebounceMs);
  session.flushTimeout.unref?.();
}
