/**
 * modules/pages/page/services/page-title-sync.helper.ts
 * Synchronizes Page/PageDoc metadata and non-root virtual tree paths on content updates.
 */

import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService } from '@/core';
import {
  NodePathVo,
  ensurePrismaFolderChain,
  getRecordSpaceId,
  isPrismaUniqueConstraintError,
} from '@/modules/pages/core';
import type {
  PageDocRanges,
  UpdatePageMetadataParams,
} from '../types/page.types';

const KNOWN_DOC_FILE_EXT_RE =
  /\.(tex|rtex|rnw|bib|bst|sty|cls|tikz|pgf|ltx|def|cfg|clo|txt|md)$/i;

export async function applyPageMetadataAndTitleUpdates(
  prisma: PrismaService,
  pageId: string,
  record: {
    spaceId?: string;
    projectId?: string;
    pageId?: string | null;
    lastKnownPath?: string;
    path?: string;
    ranges: unknown;
  },
  body: UpdatePageMetadataParams,
  eventEmitter?: EventEmitter2,
): Promise<{ cleanTitle: string | undefined; existingRanges: PageDocRanges }> {
  const recordProjectId = getRecordSpaceId(record);
  const currentDocPath = record.lastKnownPath || record.path || 'document.tex';
  const rawTitleTrimmed = body.title
    ? body.title.trim().replace(/\\/g, '/')
    : undefined;
  const hasExplicitRootPrefix = Boolean(rawTitleTrimmed?.startsWith('/'));
  const cleanTitle = rawTitleTrimmed
    ? rawTitleTrimmed.replace(/^\/+|\/+$/g, '')
    : undefined;

  if (cleanTitle) {
    let titleParsed: ReturnType<typeof NodePathVo.parse>;
    try {
      titleParsed = NodePathVo.parse(cleanTitle, cleanTitle);
    } catch {
      throw new BadRequestException(
        `Invalid document title or path: ${cleanTitle}`,
      );
    }

    const existingParsed = NodePathVo.parse(currentDocPath, 'document.tex');
    const isExplicitPathChange =
      titleParsed.segments.length > 1 || hasExplicitRootPrefix;

    let isPageRootDoc =
      existingParsed.leafName.toLowerCase() === 'main.tex' ||
      Boolean(record.pageId && record.pageId === pageId);
    if (!isPageRootDoc && prisma.page?.findFirst) {
      const owningRootPage = await Promise.resolve(
        prisma.page.findFirst({
          where: {
            spaceId: recordProjectId,
            deletedAt: null,
            OR: [{ id: pageId }, { rootDocId: pageId }],
          },
          select: { id: true },
        }),
      ).catch(() => null);
      if (owningRootPage) {
        isPageRootDoc = true;
      }
    }

    const isDisplayOnlyTitleUpdate =
      isPageRootDoc ||
      (!isExplicitPathChange &&
        !KNOWN_DOC_FILE_EXT_RE.test(titleParsed.leafName) &&
        /\.(tex|rtex|rnw)$/i.test(existingParsed.leafName));

    const targetParsed = isExplicitPathChange
      ? titleParsed
      : existingParsed.parentPath && existingParsed.parentPath !== '/'
        ? NodePathVo.parse(
            `${existingParsed.parentPath}/${titleParsed.leafName}`,
            titleParsed.leafName,
          )
        : titleParsed;

    if (!isDisplayOnlyTitleUpdate) {
      const runTitleSync = async (
        db: Pick<PrismaService, 'pageDoc' | 'pageNode' | 'page'>,
      ) => {
        const parentId = await ensurePrismaFolderChain(
          db,
          recordProjectId,
          targetParsed.folderChain,
          record.pageId,
        );
        await db.pageNode?.updateMany({
          where: {
            spaceId: recordProjectId,
            OR: [{ docId: pageId }, { id: pageId }],
          },
          data: {
            name: targetParsed.leafName,
            path: targetParsed.normalizedPath,
            depth: targetParsed.depth,
            ...(isExplicitPathChange || parentId !== null ? { parentId } : {}),
          },
        });
        await db.pageDoc?.update({
          where: { id: pageId },
          data: { lastKnownPath: targetParsed.relativePath },
        });
      };

      const executeTransactionOrDirect = async () => {
        if (typeof prisma.$transaction === 'function') {
          await prisma.$transaction(async (tx) => {
            const client = tx?.pageNode ? tx : prisma;
            await runTitleSync(client);
          });
        } else {
          await runTitleSync(prisma);
        }
        eventEmitter?.emit('pages.file-tree.change', {
          projectId: recordProjectId,
          change: {
            action: 'rename',
            node: {
              id: pageId,
              docId: pageId,
              name: targetParsed.leafName,
              path: targetParsed.normalizedPath,
            },
          },
        });
      };

      await executeTransactionOrDirect().catch((err: unknown) => {
        if (isPrismaUniqueConstraintError(err)) {
          throw new ConflictException(
            `File path already exists: ${targetParsed.normalizedPath}`,
          );
        }
        return null;
      });
    }
  }

  const existingRanges = (record.ranges as PageDocRanges) || {};
  const updatedRanges = {
    ...existingRanges,
    ...(body.status ? { status: body.status } : {}),
    ...(body.documentType !== undefined
      ? { documentType: body.documentType }
      : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
  };

  if (
    body.status ||
    body.documentType !== undefined ||
    body.description !== undefined
  ) {
    await prisma.pageDoc
      .update({
        where: { id: pageId },
        data: { ranges: updatedRanges },
      })
      .catch(() => null);
  }

  const pageDataToUpdate: Prisma.PageUncheckedUpdateManyInput = {
    ...(cleanTitle ? { title: cleanTitle } : {}),
    ...(body.status ? { status: body.status } : {}),
    ...(body.documentType !== undefined
      ? { documentType: body.documentType }
      : {}),
    ...(body.description !== undefined
      ? { description: body.description }
      : {}),
    ...(body.compiler ? { compiler: body.compiler } : {}),
    ...(body.texlive ? { texlive: body.texlive } : {}),
    ...(body.spellLang ? { spellLang: body.spellLang } : {}),
    ...(body.rootDocId ? { rootDocId: body.rootDocId } : {}),
  };

  if (Object.keys(pageDataToUpdate).length > 0 && prisma.page?.updateMany) {
    const targetCanonicalPageId = record.pageId || undefined;
    await Promise.resolve(
      prisma.page.updateMany({
        where: {
          spaceId: recordProjectId,
          OR: [
            { id: pageId },
            { rootDocId: pageId },
            ...(targetCanonicalPageId ? [{ id: targetCanonicalPageId }] : []),
          ],
        },
        data: pageDataToUpdate,
      }),
    ).catch(() => null);
  }

  return { cleanTitle, existingRanges };
}
