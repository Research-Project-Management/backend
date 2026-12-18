import { ReviewStatus } from '@prisma/client';
import { isUUID } from 'class-validator';
import type { PrismaService } from '@/core';
import type { DocReviewWithRound } from '../mappers/review.mapper';

export interface DocReviewMutationPayload {
  status: ReviewStatus;
  roundNumber: number;
  requestedById: string | null;
  requestedAt: Date | null;
  verdictById: string | null;
  verdictAt: Date | null;
  notes: string | null;
  deadline: Date | null;
}

function extractPageSpaceId(page: unknown): string | undefined {
  if (!page || typeof page !== 'object') return undefined;
  if ('spaceId' in page && typeof page.spaceId === 'string') {
    return page.spaceId;
  }
  if ('projectId' in page && typeof page.projectId === 'string') {
    return page.projectId;
  }
  return undefined;
}

export async function getOverviewDataHelper(
  prisma: PrismaService,
  spaceId: string,
  explicitPageId?: string,
) {
  let targetSpaceId = spaceId;
  let targetPageId: string | undefined =
    explicitPageId && isUUID(explicitPageId) ? explicitPageId : undefined;

  if (prisma.page?.findUnique) {
    const page = await Promise.resolve(
      prisma.page.findUnique({
        where: { id: spaceId },
        select: { id: true, spaceId: true },
      }),
    ).catch(() => null);
    const resolvedSpaceId = extractPageSpaceId(page);
    if (resolvedSpaceId) {
      targetSpaceId = resolvedSpaceId;
      if (!targetPageId && page?.id) targetPageId = page.id;
    }
  }

  const pageFilter = targetPageId ? { pageId: targetPageId } : {};
  const docScopeWhere = {
    spaceId: targetSpaceId,
    ...pageFilter,
    deletedAt: null,
  };

  const [docs, nodes, allThreads, allChanges, reviews] = await Promise.all([
    prisma.pageDoc.findMany({
      where: docScopeWhere,
      select: { id: true, pageId: true, lastKnownPath: true },
      orderBy: { createdAt: 'asc' },
    }),
    prisma.pageNode.findMany({
      where: { spaceId: targetSpaceId, ...pageFilter, type: 'DOC' },
      select: {
        id: true,
        pageId: true,
        docId: true,
        name: true,
        path: true,
        sortOrder: true,
        page: { select: { rootDocId: true } },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    }),
    prisma.docComment.findMany({
      where: { deletedAt: null, doc: docScopeWhere },
      include: {
        replies: {
          where: { deletedAt: null },
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: [{ startLine: 'asc' }, { createdAt: 'asc' }],
    }),
    prisma.docChange.findMany({
      where: { doc: docScopeWhere },
      orderBy: [
        { startLine: 'asc' },
        { startCol: 'asc' },
        { createdAt: 'asc' },
      ],
    }),
    prisma.docReview.findMany({
      where: { doc: docScopeWhere },
      select: { docId: true, status: true },
    }),
  ]);

  return { docs, nodes, allThreads, allChanges, reviews };
}

export async function findDocReviewHelper(
  prisma: PrismaService,
  docId: string,
): Promise<DocReviewWithRound | null> {
  if (!prisma.docReview?.findUnique) return null;
  return prisma.docReview.findUnique({
    where: { docId },
    include: {
      doc: { select: { spaceId: true } },
      rounds: { orderBy: { roundNumber: 'desc' }, take: 1 },
    },
  });
}

async function upsertReviewRoundHelper(
  db: Pick<PrismaService, 'reviewRound'>,
  docId: string,
  data: DocReviewMutationPayload,
): Promise<void> {
  if (!db.reviewRound?.upsert) return;
  await db.reviewRound.upsert({
    where: {
      docId_roundNumber: { docId, roundNumber: data.roundNumber },
    },
    create: {
      docId,
      roundNumber: data.roundNumber,
      status: data.status,
      requestedById: data.requestedById,
      requestedAt: data.requestedAt,
      verdictById: data.verdictById,
      verdictAt: data.verdictAt,
      notes: data.notes,
      deadline: data.deadline,
    },
    update: {
      status: data.status,
      requestedById: data.requestedById,
      requestedAt: data.requestedAt,
      verdictById: data.verdictById,
      verdictAt: data.verdictAt,
      notes: data.notes,
      deadline: data.deadline,
    },
  });
}

export async function updateDocReviewCasHelper(
  prisma: PrismaService,
  docId: string,
  spaceId: string,
  expectedVersion: number,
  data: DocReviewMutationPayload,
): Promise<boolean> {
  if (!prisma.docReview?.updateMany) return true;

  const applyUpdate = async (
    db: Pick<PrismaService, 'docReview' | 'reviewRound'>,
  ): Promise<boolean> => {
    const res = await db.docReview.updateMany({
      where: { docId, version: expectedVersion, doc: { spaceId } },
      data: {
        status: data.status,
        currentRound: data.roundNumber,
        version: { increment: 1 },
      },
    });
    if (res.count === 0) return false;
    await upsertReviewRoundHelper(db, docId, data);
    return true;
  };

  if (typeof prisma.$transaction === 'function') {
    return prisma.$transaction(async (tx) => {
      const client = tx?.docReview ? tx : prisma;
      return applyUpdate(client);
    });
  }
  return applyUpdate(prisma);
}

export async function createOrUpsertDocReviewHelper(
  prisma: PrismaService,
  docId: string,
  data: DocReviewMutationPayload,
): Promise<void> {
  if (!prisma.docReview) return;

  const applyCreate = async (
    db: Pick<PrismaService, 'docReview' | 'reviewRound'>,
  ) => {
    if (db.docReview.create) {
      await db.docReview.create({
        data: {
          docId,
          status: data.status,
          currentRound: data.roundNumber,
          version: 1,
        },
      });
    } else if (db.docReview.upsert) {
      await db.docReview.upsert({
        where: { docId },
        create: {
          docId,
          status: data.status,
          currentRound: data.roundNumber,
          version: 1,
        },
        update: {
          status: data.status,
          currentRound: data.roundNumber,
          version: { increment: 1 },
        },
      });
    }
    await upsertReviewRoundHelper(db, docId, data);
  };

  if (typeof prisma.$transaction === 'function') {
    await prisma.$transaction(async (tx) => {
      const client = tx?.docReview ? tx : prisma;
      await applyCreate(client);
    });
    return;
  }
  await applyCreate(prisma);
}
