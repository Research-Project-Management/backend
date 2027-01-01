/**
 * modules/pages/page/services/page-trash.helper.ts
 * Trash listing, bounded-concurrency restore, and permanent purge helpers for PageTrashService.
 */

import { BadRequestException, NotFoundException } from '@nestjs/common';
import { PageNode } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService, isUuid, mapWithConcurrency } from '@/core';
import {
  NodePathVo,
  PageDomainEventBus,
  ensureCanonicalPageId,
  ensurePrismaFolderChain,
  getRecordSpaceId,
  resolveActiveSpaceId,
} from '@/modules/pages/core';
import { DocstoreService, hydratePageDocLines } from '@/modules/pages/docstore';
import {
  MAX_RESTORED_SUFFIX_ATTEMPTS,
  buildRestoredCandidatePath,
  isSameBackingAssetConflict,
} from '../domain/restored-path.policy';

const RESTORE_CONCURRENCY = 8;

async function ensureRestoredAssetNode(
  prisma: PrismaService,
  params: {
    spaceId: string;
    pageId?: string | null;
    rawPath: string;
    fallbackLeaf: string;
    type: 'DOC' | 'FILE';
    assetId: string;
  },
): Promise<{ node: PageNode; parsed: ReturnType<typeof NodePathVo.parse> }> {
  const baseParsed = NodePathVo.parse(params.rawPath, params.fallbackLeaf);
  const existingNode = await prisma.pageNode.findFirst({
    where: {
      spaceId: params.spaceId,
      ...(params.type === 'DOC'
        ? { docId: params.assetId }
        : { fileId: params.assetId }),
    },
  });
  if (existingNode) return { node: existingNode, parsed: baseParsed };

  const canonicalPageId = await ensureCanonicalPageId(
    prisma,
    params.spaceId,
    params.pageId,
  );
  const parentId = await ensurePrismaFolderChain(
    prisma,
    params.spaceId,
    baseParsed.folderChain,
    canonicalPageId,
  );

  let attempt = 0;
  let candidate = buildRestoredCandidatePath(baseParsed, 0);
  let pathConflict = await prisma.pageNode.findFirst?.({
    where: {
      spaceId: params.spaceId,
      pageId: canonicalPageId,
      path: candidate.normalizedPath,
    },
  });

  while (
    pathConflict &&
    !isSameBackingAssetConflict(pathConflict, params.type, params.assetId)
  ) {
    attempt++;
    candidate = buildRestoredCandidatePath(baseParsed, attempt);
    pathConflict =
      attempt <= MAX_RESTORED_SUFFIX_ATTEMPTS
        ? await prisma.pageNode.findFirst?.({
            where: {
              spaceId: params.spaceId,
              pageId: canonicalPageId,
              path: candidate.normalizedPath,
            },
          })
        : null;
  }

  if (candidate.relativePath !== baseParsed.relativePath) {
    if (params.type === 'DOC') {
      await prisma.pageDoc
        ?.updateMany?.({
          where: { id: params.assetId, spaceId: params.spaceId },
          data: { lastKnownPath: candidate.relativePath },
        })
        ?.catch(() => null);
    } else {
      await prisma.pageFile
        ?.updateMany?.({
          where: { id: params.assetId, spaceId: params.spaceId },
          data: { lastKnownPath: candidate.relativePath },
        })
        ?.catch(() => null);
    }
  }

  const node = await prisma.pageNode.create({
    data: {
      spaceId: params.spaceId,
      pageId: canonicalPageId,
      parentId,
      name: candidate.leafName,
      path: candidate.normalizedPath,
      depth: baseParsed.depth,
      type: params.type,
      ...(params.type === 'DOC'
        ? { docId: params.assetId }
        : { fileId: params.assetId }),
    },
  });

  return { node, parsed: candidate.parsed };
}

export async function restoreDeletedDocOrFile(
  prisma: PrismaService,
  docstoreService: DocstoreService,
  eventEmitter: EventEmitter2 | undefined,
  pageId: string,
  targetSpaceId?: string,
) {
  const deletedPage = prisma.page?.findUnique
    ? await Promise.resolve(
        prisma.page.findUnique({
          where: { id: pageId },
          select: {
            id: true,
            spaceId: true,
            title: true,
            rootDocId: true,
            deletedAt: true,
          },
        }),
      ).catch(() => null)
    : null;

  if (
    deletedPage &&
    deletedPage.deletedAt &&
    (!targetSpaceId || deletedPage.spaceId === targetSpaceId)
  ) {
    const spaceId = deletedPage.spaceId;
    const [pageDocs, pageFiles] = await Promise.all([
      prisma.pageDoc.findMany({
        where: { pageId: deletedPage.id, spaceId },
        select: { id: true, lastKnownPath: true },
      }),
      prisma.pageFile.findMany({
        where: { pageId: deletedPage.id, spaceId },
        select: { id: true, lastKnownPath: true },
      }),
    ]);

    await Promise.all([
      prisma.page.update({
        where: { id: deletedPage.id },
        data: { deletedAt: null },
      }),
      prisma.pageDoc.updateMany({
        where: { pageId: deletedPage.id, spaceId },
        data: { deletedAt: null },
      }),
      prisma.pageFile.updateMany({
        where: { pageId: deletedPage.id, spaceId },
        data: { deletedAt: null },
      }),
    ]);

    const restoreTasks: Array<{
      rawPath: string;
      fallbackLeaf: string;
      type: 'DOC' | 'FILE';
      assetId: string;
    }> = [
      ...pageDocs.map((d) => ({
        rawPath: d.lastKnownPath || 'main.tex',
        fallbackLeaf: 'main.tex',
        type: 'DOC' as const,
        assetId: d.id,
      })),
      ...pageFiles.map((f) => ({
        rawPath: f.lastKnownPath || 'restored.bin',
        fallbackLeaf: 'restored.bin',
        type: 'FILE' as const,
        assetId: f.id,
      })),
    ];

    await mapWithConcurrency(restoreTasks, RESTORE_CONCURRENCY, (task) =>
      ensureRestoredAssetNode(prisma, {
        spaceId,
        pageId: deletedPage.id,
        ...task,
      }),
    );

    eventEmitter?.emit('pages.file-tree.change', {
      spaceId,
      pageId: deletedPage.id,
      change: { action: 'create', node: { id: deletedPage.id } },
    });

    return {
      success: true,
      page: {
        id: deletedPage.id,
        title: deletedPage.title,
        spaceId,
      },
    };
  }

  const doc = targetSpaceId
    ? await prisma.pageDoc.findFirst({
        where: { id: pageId, spaceId: targetSpaceId },
      })
    : await prisma.pageDoc.findUnique({ where: { id: pageId } });

  if (doc) {
    const docSpaceId = getRecordSpaceId(doc);
    const docPageId = doc.pageId ?? null;
    await docstoreService.patchDoc(docSpaceId, pageId, { deleted: false });

    const rawDocPath =
      doc.lastKnownPath || (doc as { path?: string }).path || 'restored.tex';
    const { node: existingNode, parsed } = await ensureRestoredAssetNode(
      prisma,
      {
        spaceId: docSpaceId,
        pageId: docPageId,
        rawPath: rawDocPath,
        fallbackLeaf: 'restored.tex',
        type: 'DOC',
        assetId: doc.id,
      },
    );

    if (docPageId && prisma.page?.updateMany) {
      await Promise.resolve(
        prisma.page.updateMany({
          where: {
            id: docPageId,
            spaceId: docSpaceId,
            deletedAt: { not: null },
          },
          data: { deletedAt: null },
        }),
      ).catch(() => undefined);
    }

    if (
      docPageId &&
      /\.(tex|rtex|rnw)$/i.test(parsed.leafName) &&
      prisma.page?.updateMany
    ) {
      await Promise.resolve(
        prisma.page.updateMany({
          where: { id: docPageId, spaceId: docSpaceId, rootDocId: null },
          data: { rootDocId: doc.id },
        }),
      ).catch(() => undefined);
    }

    eventEmitter?.emit('pages.file-tree.change', {
      spaceId: docSpaceId,
      change: { action: 'create', node: existingNode },
    });

    const lines = await hydratePageDocLines(docstoreService, doc);
    return {
      success: true,
      page: {
        id: doc.id,
        title: parsed.relativePath,
        content: lines.join('\n'),
        spaceId: docSpaceId,
      },
    };
  }

  const file = targetSpaceId
    ? await prisma.pageFile.findFirst({
        where: { id: pageId, spaceId: targetSpaceId },
      })
    : await prisma.pageFile.findUnique({ where: { id: pageId } });

  if (file) {
    const fileSpaceId = getRecordSpaceId(file);
    const filePageId = file.pageId ?? null;
    await prisma.pageFile.update({
      where: { id: pageId },
      data: { deletedAt: null },
    });

    const rawFilePath =
      file.lastKnownPath || (file as { name?: string }).name || 'restored.bin';
    const { node: existingNode } = await ensureRestoredAssetNode(prisma, {
      spaceId: fileSpaceId,
      pageId: filePageId,
      rawPath: rawFilePath,
      fallbackLeaf: 'restored.bin',
      type: 'FILE',
      assetId: file.id,
    });

    eventEmitter?.emit('pages.file-tree.change', {
      spaceId: fileSpaceId,
      change: { action: 'create', node: existingNode },
    });

    return {
      success: true,
      page: {
        id: file.id,
        title: rawFilePath,
        spaceId: fileSpaceId,
      },
    };
  }

  throw new NotFoundException({
    statusCode: 404,
    code: 'RESOURCE_NOT_FOUND',
    message: `Document ${pageId} not found`,
  });
}

export async function getTrashPagesInSpace(
  prisma: PrismaService,
  spaceId: string,
) {
  if (!isUuid(spaceId) || !prisma.page?.findMany) {
    return { pages: [], total: 0 };
  }
  const rows = await prisma.page.findMany({
    where: { spaceId, deletedAt: { not: null } },
    orderBy: { deletedAt: 'desc' },
  });

  const creatorIds = Array.from(
    new Set(
      rows.map((p) => p.createdById).filter((id): id is string => Boolean(id)),
    ),
  );
  const creators =
    creatorIds.length > 0 && prisma.user?.findMany
      ? await Promise.resolve(
          prisma.user.findMany({
            where: { id: { in: creatorIds } },
            select: {
              id: true,
              email: true,
              profile: { select: { name: true } },
            },
          }),
        ).catch(() => [])
      : [];
  const creatorById = new Map(creators.map((u) => [u.id, u]));

  const pages = rows.map((page) => {
    const creator = page.createdById
      ? creatorById.get(page.createdById)
      : undefined;
    return {
      id: page.id,
      title: page.title || 'Untitled',
      description: page.description ?? '',
      status: page.status,
      thumbnail: page.thumbnail ?? undefined,
      pdfThumbnail: page.thumbnail ?? undefined,
      spaceId,
      author: {
        id: creator?.id ?? page.createdById ?? undefined,
        name:
          creator?.profile?.name || creator?.email?.split('@')[0] || 'Author',
      },
      labels: [],
      deletedAt: page.deletedAt?.toISOString() ?? null,
      createdAt: page.createdAt.toISOString(),
      updatedAt: page.updatedAt.toISOString(),
    };
  });

  return { pages, total: pages.length };
}

export async function purgePagePermanentlyInSpace(
  prisma: PrismaService,
  domainEventBus: PageDomainEventBus,
  eventEmitter: EventEmitter2 | undefined,
  pageId: string,
  authorizedSpaceId?: string | { id: string } | null,
) {
  if (!isUuid(pageId)) {
    throw new NotFoundException(`Page ${pageId} not found`);
  }
  const targetSpaceId = resolveActiveSpaceId(authorizedSpaceId);
  const pageRow = await prisma.page.findUnique({
    where: { id: pageId },
    select: { id: true, spaceId: true, deletedAt: true },
  });
  if (!pageRow || (targetSpaceId && pageRow.spaceId !== targetSpaceId)) {
    throw new NotFoundException(`Page ${pageId} not found`);
  }
  if (!pageRow.deletedAt) {
    throw new BadRequestException(
      'Move page to trash before permanently deleting it.',
    );
  }

  const spaceId = pageRow.spaceId;
  const [pageFiles, pageDocs] = await Promise.all([
    prisma.pageFile.findMany({
      where: { pageId: pageRow.id, spaceId },
      select: { id: true, sizeBytes: true, blobId: true, hash: true },
    }),
    prisma.pageDoc.findMany({
      where: { pageId: pageRow.id, spaceId },
      select: { id: true, inStorage: true, storageKey: true },
    }),
  ]);

  if (pageDocs.length > 0) {
    await domainEventBus.publish({
      type: 'page.nodes.deleted',
      spaceId,
      deletedDocIds: pageDocs.map((d) => d.id),
      deletedFileIds: pageFiles.map((f) => f.id),
      hadRootDoc: true,
      occurredAt: Date.now(),
    });
  }

  await prisma.$transaction(async (tx) => {
    await tx.pageLabel.deleteMany({ where: { pageId: pageRow.id } });
    await tx.pageNode.deleteMany({ where: { pageId: pageRow.id, spaceId } });
    await tx.pageFile.deleteMany({ where: { pageId: pageRow.id, spaceId } });
    await tx.pageDoc.deleteMany({ where: { pageId: pageRow.id, spaceId } });
    await tx.page.delete({ where: { id: pageRow.id } });
  });

  eventEmitter?.emit('pages.page.deleted', {
    spaceId,
    pageId: pageRow.id,
    deletedFiles: pageFiles,
    deletedDocs: pageDocs,
  });

  return { success: true, purgedPageId: pageRow.id };
}
