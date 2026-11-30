/**
 * modules/pages/filestore/filestore-node-sync.helper.ts
 * PageNode virtual-tree synchronization, upload path conflict checks, and canonical pageId resolution.
 */

import { Logger } from '@nestjs/common';
import { PrismaService, isUuid } from '@/core';
import {
  NodePathVo,
  ensureCanonicalPageId,
  ensurePrismaFolderChain,
  resolveCanonicalPageId,
} from '@/modules/pages/core';
import { DuplicateFileException } from './domain/filestore.errors';

export interface SyncFileNodePayload {
  id: string;
  spaceId: string;
  projectId: string;
  pageId: string;
  lastKnownPath: string;
  sizeBytes: number;
  hash: string;
  deleted: boolean;
}

export async function syncFileNodeHelper(
  prisma: PrismaService,
  logger: Logger,
  data: SyncFileNodePayload,
): Promise<void> {
  if (!prisma?.pageNode) return;

  try {
    if (data.deleted) {
      await prisma.pageNode.deleteMany?.({
        where: { spaceId: data.spaceId, fileId: data.id },
      });
      return;
    }

    const parsed = NodePathVo.parse(
      data.lastKnownPath || 'unnamed.bin',
      'unnamed.bin',
    );

    const existingByFileId = await prisma.pageNode.findFirst?.({
      where: { spaceId: data.spaceId, fileId: data.id },
    });

    if (existingByFileId) {
      const pathChanged = existingByFileId.path !== parsed.normalizedPath;
      const nextParentId = pathChanged
        ? await ensurePrismaFolderChain(
            prisma,
            data.spaceId,
            parsed.folderChain,
            data.pageId,
          )
        : undefined;
      await prisma.pageNode.updateMany?.({
        where: { id: existingByFileId.id, spaceId: data.spaceId },
        data: {
          ...(data.pageId && existingByFileId.pageId !== data.pageId
            ? { pageId: data.pageId }
            : {}),
          ...(pathChanged
            ? {
                name: parsed.leafName,
                path: parsed.normalizedPath,
                depth: parsed.depth,
                parentId: nextParentId ?? null,
              }
            : {}),
        },
      });
      return;
    }

    const parentId = await ensurePrismaFolderChain(
      prisma,
      data.spaceId,
      parsed.folderChain,
      data.pageId,
    );

    const existingByPath =
      (await prisma.pageNode.findUnique?.({
        where: {
          pageId_path: { pageId: data.pageId, path: parsed.normalizedPath },
        },
      })) ??
      (await prisma.pageNode.findFirst?.({
        where: {
          spaceId: data.spaceId,
          pageId: data.pageId,
          path: parsed.normalizedPath,
        },
      }));

    if (existingByPath) {
      if (existingByPath.type === 'FILE') {
        if (existingByPath.fileId && existingByPath.fileId !== data.id) {
          await prisma.pageFile?.updateMany?.({
            where: {
              id: existingByPath.fileId,
              spaceId: data.spaceId,
              deletedAt: null,
            },
            data: { deletedAt: new Date() },
          });
        }
        await prisma.pageNode.updateMany?.({
          where: { id: existingByPath.id, spaceId: data.spaceId },
          data: { fileId: data.id },
        });
      }
      return;
    }

    if (prisma.pageNode.create) {
      await prisma.pageNode.create({
        data: {
          spaceId: data.spaceId,
          pageId: data.pageId,
          parentId,
          type: 'FILE',
          name: parsed.leafName,
          path: parsed.normalizedPath,
          depth: parsed.depth,
          fileId: data.id,
          sortOrder: 0,
        },
      });
    }
  } catch (err: unknown) {
    logger.warn(
      `Failed to sync PageNode for file '${data.id}' in space '${data.spaceId}': ${(err as Error).message}`,
    );
  }
}

export async function assertUploadPathAvailableHelper(
  prisma: PrismaService,
  projectId: string,
  relativePath: string,
  pageId?: string | null,
): Promise<void> {
  if (!prisma.pageNode?.findFirst) return;
  const parsed = NodePathVo.parse(relativePath);
  const effectivePageId = await ensureCanonicalPageId(
    prisma,
    projectId,
    pageId,
    { autoCreate: false },
  );
  const pageFilter = effectivePageId ? { pageId: effectivePageId } : {};

  const existingAtTarget = await Promise.resolve(
    prisma.pageNode.findFirst({
      where: {
        spaceId: projectId,
        ...pageFilter,
        path: parsed.normalizedPath,
      },
      select: { id: true, type: true },
    }),
  ).catch(() => null);
  if (existingAtTarget && existingAtTarget.type !== 'FILE') {
    throw new DuplicateFileException(relativePath, projectId);
  }

  if (parsed.folderChain.length > 0) {
    const blockingAncestor = await Promise.resolve(
      prisma.pageNode.findFirst({
        where: {
          spaceId: projectId,
          ...pageFilter,
          path: { in: parsed.folderChain.map((seg) => seg.path) },
          type: { not: 'FOLDER' },
        },
        select: { id: true, type: true },
      }),
    ).catch(() => null);
    if (blockingAncestor) {
      throw new DuplicateFileException(relativePath, projectId);
    }
  }
}

export async function resolveFilestorePageIdHelper(
  prisma: PrismaService,
  projectId: string,
  candidatePageId?: string | null,
): Promise<string | undefined> {
  const trimmedCandidate = candidatePageId?.trim() || undefined;
  if (!trimmedCandidate || !isUuid(trimmedCandidate)) {
    return ensureCanonicalPageId(prisma, projectId, undefined, {
      autoCreate: false,
    });
  }

  if (prisma.page?.findUnique) {
    const page = await Promise.resolve(
      prisma.page.findUnique({
        where: { id: trimmedCandidate },
        select: { id: true, spaceId: true, deletedAt: true },
      }),
    ).catch(() => null);
    if (page?.id && !page.deletedAt) {
      return !page.spaceId || page.spaceId === projectId ? page.id : undefined;
    }
  }

  if (prisma.pageDoc?.findFirst) {
    const doc = await Promise.resolve(
      prisma.pageDoc.findFirst({
        where: { id: trimmedCandidate, spaceId: projectId },
        select: { id: true, pageId: true },
      }),
    ).catch(() => null);
    if (doc) {
      return (doc as { pageId?: string | null }).pageId ?? undefined;
    }
  }

  const canonical = await resolveCanonicalPageId(
    prisma,
    projectId,
    trimmedCandidate,
  ).catch(() => undefined);
  if (canonical) return canonical;

  return ensureCanonicalPageId(prisma, projectId, trimmedCandidate, {
    autoCreate: false,
  });
}
