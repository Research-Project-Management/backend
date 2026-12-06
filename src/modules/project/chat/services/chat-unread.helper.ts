import { Prisma } from '@prisma/client';
import type { PrismaService } from '@/core/infrastructure/database/prisma.service';

export interface UnreadThresholdCandidate {
  readonly conversationId: string;
  readonly lastMessageAt: Date | null | undefined;
  readonly lastReadAt: Date | null | undefined;
}

export function collectUnreadThresholds(
  candidates: readonly UnreadThresholdCandidate[],
): Map<string, Date> {
  const thresholds = new Map<string, Date>();
  const epoch = new Date(0);
  for (const item of candidates) {
    const effectiveLastRead = item.lastReadAt ?? epoch;
    if (item.lastMessageAt && item.lastMessageAt > effectiveLastRead) {
      thresholds.set(item.conversationId, effectiveLastRead);
    }
  }
  return thresholds;
}

interface UnreadCountRow {
  conversation_id: string;
  unread_count: number | bigint;
}

/**
 * Bounded SQL group-count query joining per-conversation `last_read_at`
 * thresholds in PostgreSQL and returning ONLY `(conversation_id, unread_count)`
 * rows in O(C) memory (eliminating `1970-01-01` full-history message dumps).
 */
export async function queryUnreadCountsByThreshold(
  prisma: PrismaService,
  userId: string,
  unreadThresholds: ReadonlyMap<string, Date>,
): Promise<Map<string, number>> {
  const unreadCountMap = new Map<string, number>();
  if (unreadThresholds.size === 0 || typeof prisma.$queryRaw !== 'function') {
    return unreadCountMap;
  }

  const thresholdTuples = Array.from(unreadThresholds.entries()).map(
    ([conversationId, lastReadAt]) =>
      Prisma.sql`(${conversationId}::uuid, ${lastReadAt}::timestamptz)`,
  );

  const rows = await prisma.$queryRaw<UnreadCountRow[]>(Prisma.sql`
    WITH thresholds(conversation_id, last_read_at) AS (
      VALUES ${Prisma.join(thresholdTuples)}
    )
    SELECT
      m.conversation_id::text AS conversation_id,
      COUNT(*)::int AS unread_count
    FROM messages m
    INNER JOIN thresholds t
      ON t.conversation_id = m.conversation_id
    WHERE m.is_deleted = false
      AND m.sender_id <> ${userId}::uuid
      AND m.created_at > t.last_read_at
    GROUP BY m.conversation_id
  `);

  for (const row of rows) {
    const count = Number(row.unread_count);
    if (count > 0) {
      unreadCountMap.set(row.conversation_id, count);
    }
  }

  return unreadCountMap;
}
