import { PrismaService } from '@/core';
import { getErrorCode } from '@/modules/library/core';

const SYSTEM_USER_UUID = '00000000-0000-0000-0000-000000000000';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function splitInboxConsumerKey(rawKey: string): {
  consumer: string;
  eventId: string;
} {
  const idx = rawKey.indexOf(':');
  return idx <= 0
    ? { consumer: 'default', eventId: rawKey }
    : { consumer: rawKey.slice(0, idx), eventId: rawKey.slice(idx + 1) };
}

function isUniqueViolation(err: unknown): boolean {
  const code = getErrorCode(err);
  return code === 'P2002' || code === '23505';
}

export async function tryAcquireInboxLeaseInDb(
  prisma: PrismaService,
  idempotencyKey: string,
  status: string,
  expiresAt: Date,
  ownerToken: string,
): Promise<{ acquired: boolean; reason?: 'ALREADY_COMPLETED' | 'IN_FLIGHT' }> {
  const now = new Date();
  if (typeof prisma?.libraryInboxRecord?.create === 'function') {
    const { consumer, eventId } = splitInboxConsumerKey(idempotencyKey);
    try {
      await prisma.libraryInboxRecord.create({
        data: {
          consumer,
          eventId,
          status,
          ownerToken,
          leaseExpiresAt: expiresAt,
          completedAt: null,
          expiresAt,
        },
      });
      return { acquired: true };
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
    }

    if (typeof prisma.libraryInboxRecord.updateMany === 'function') {
      const reclaimed = await prisma.libraryInboxRecord.updateMany({
        where: {
          consumer,
          eventId,
          status: { not: 'completed' },
          OR: [
            { leaseExpiresAt: null },
            { leaseExpiresAt: { lte: now } },
            { expiresAt: { lte: now } },
          ],
        },
        data: {
          status,
          ownerToken,
          leaseExpiresAt: expiresAt,
          completedAt: null,
          expiresAt,
        },
      });
      if (reclaimed.count > 0) return { acquired: true };
    }

    const existing = await prisma.libraryInboxRecord.findUnique?.({
      where: { consumer_eventId: { consumer, eventId } },
      select: { status: true },
    });
    return existing?.status === 'completed'
      ? { acquired: false, reason: 'ALREADY_COMPLETED' }
      : { acquired: false, reason: 'IN_FLIGHT' };
  }

  if (typeof prisma?.idempotencyRecord?.create === 'function') {
    const spaceId = SYSTEM_USER_UUID;
    try {
      await prisma.idempotencyRecord.create({
        data: {
          spaceId,
          actorId: SYSTEM_USER_UUID,
          idempotencyKey,
          status,
          expiresAt,
        },
      });
      return { acquired: true };
    } catch (err: unknown) {
      if (!isUniqueViolation(err)) throw err;
    }
    if (typeof prisma.idempotencyRecord.updateMany === 'function') {
      const reclaimed = await prisma.idempotencyRecord.updateMany({
        where: {
          spaceId,
          idempotencyKey,
          status: { not: 'completed' },
          expiresAt: { lte: now },
        },
        data: { status, expiresAt },
      });
      if (reclaimed.count > 0) return { acquired: true };
    }
    const existing = await prisma.idempotencyRecord.findUnique?.({
      where: { spaceId_idempotencyKey: { spaceId, idempotencyKey } },
      select: { status: true },
    });
    return existing?.status === 'completed'
      ? { acquired: false, reason: 'ALREADY_COMPLETED' }
      : { acquired: false, reason: 'IN_FLIGHT' };
  }

  return { acquired: true };
}

export async function renewInboxLeaseInDb(
  prisma: PrismaService,
  idempotencyKey: string,
  expiresAt: Date,
  ownerToken?: string,
): Promise<boolean> {
  if (typeof prisma?.libraryInboxRecord?.updateMany === 'function') {
    const { consumer, eventId } = splitInboxConsumerKey(idempotencyKey);
    const res = await prisma.libraryInboxRecord.updateMany({
      where: {
        consumer,
        eventId,
        status: 'processing',
        ...(ownerToken ? { OR: [{ ownerToken }, { ownerToken: null }] } : {}),
      },
      data: { leaseExpiresAt: expiresAt, expiresAt },
    });
    return res.count > 0;
  }
  if (typeof prisma?.idempotencyRecord?.updateMany === 'function') {
    const res = await prisma.idempotencyRecord.updateMany({
      where: {
        spaceId: SYSTEM_USER_UUID,
        idempotencyKey,
        status: { in: ['processing', 'in_progress'] },
      },
      data: { expiresAt },
    });
    return res.count > 0;
  }
  return false;
}

export async function completeInboxLeaseInDb(
  prisma: PrismaService,
  idempotencyKey: string,
  expiresAt: Date,
  ownerToken?: string,
): Promise<void> {
  const now = new Date();
  if (typeof prisma?.libraryInboxRecord?.updateMany === 'function') {
    const { consumer, eventId } = splitInboxConsumerKey(idempotencyKey);
    const res = await prisma.libraryInboxRecord.updateMany({
      where: {
        consumer,
        eventId,
        ...(ownerToken ? { OR: [{ ownerToken }, { ownerToken: null }] } : {}),
      },
      data: {
        status: 'completed',
        completedAt: now,
        leaseExpiresAt: null,
        expiresAt,
      },
    });
    if (
      res.count === 0 &&
      typeof prisma.libraryInboxRecord.create === 'function'
    ) {
      const existing = await prisma.libraryInboxRecord.findUnique?.({
        where: { consumer_eventId: { consumer, eventId } },
        select: { status: true },
      });
      if (!existing) {
        await prisma.libraryInboxRecord
          .create({
            data: {
              consumer,
              eventId,
              status: 'completed',
              ownerToken: ownerToken ?? null,
              leaseExpiresAt: null,
              completedAt: now,
              expiresAt,
            },
          })
          .catch((err: unknown) => {
            if (!isUniqueViolation(err)) throw err;
          });
      }
    }
    return;
  }

  if (typeof prisma?.idempotencyRecord?.upsert === 'function') {
    const safeUserId = UUID_RE.test(SYSTEM_USER_UUID)
      ? SYSTEM_USER_UUID
      : SYSTEM_USER_UUID;
    await prisma.idempotencyRecord.upsert({
      where: {
        spaceId_idempotencyKey: { spaceId: safeUserId, idempotencyKey },
      },
      create: {
        spaceId: safeUserId,
        actorId: safeUserId,
        idempotencyKey,
        status: 'completed',
        expiresAt,
      },
      update: { status: 'completed', expiresAt },
    });
  }
}
