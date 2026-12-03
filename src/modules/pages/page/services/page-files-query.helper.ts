/**
 * modules/pages/page/services/page-files-query.helper.ts
 * Scoped Page file-list resolution and legacy root-node catalog hydration helpers.
 */

import { NotFoundException } from '@nestjs/common';
import { PageDoc, PageNode } from '@prisma/client';
import { PrismaService, mapWithConcurrency } from '@/core';
import {
  filterRecordsByPageScope,
  getRecordSpaceId,
  isRecordDeleted,
  resolveSpaceRootDocIds,
} from '@/modules/pages/core';
import { DocstoreService, hydratePageDocLines } from '@/modules/pages/docstore';
import type { PageDocRanges } from '../types/page.types';

const HYDRATION_CONCURRENCY = 8;

export async function resolvePageFilesList(
  prisma: PrismaService,
  docstoreService: DocstoreService,
  pageId: string,
  targetProjectId?: string,
  options?: { includeContent?: boolean },
) {
  let projectId: string | null = targetProjectId ?? null;
  let rootDoc: PageDoc | null = null;

  const [directDoc, pageRow, directNode] = await Promise.all([
    prisma.pageDoc.findUnique({ where: { id: pageId } }),
    Promise.resolve(
      prisma.page?.findUnique?.({
        where: { id: pageId },
        select: { id: true, spaceId: true, rootDocId: true, deletedAt: true },
      }),
    ).catch(() => null),
    prisma.pageNode.findUnique({
      where: { id: pageId },
      include: { doc: true },
    }),
  ]);

  let record: PageDoc | null = directDoc;

  if (!record && pageRow && !isRecordDeleted(pageRow)) {
    const pageSpaceId = getRecordSpaceId(pageRow);
    if (targetProjectId && pageSpaceId !== targetProjectId) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Document ${pageId} not found`,
      });
    }
    if (!targetProjectId) projectId = pageSpaceId;
    if (pageRow.rootDocId) {
      record = await prisma.pageDoc.findUnique({
        where: { id: pageRow.rootDocId },
      });
    }
  }

  if (!record && directNode) {
    const nodeSpaceId = getRecordSpaceId(directNode);
    if (directNode.doc) {
      record = directNode.doc;
      if (!targetProjectId) projectId = nodeSpaceId;
      rootDoc = directNode.doc;
    } else {
      if (targetProjectId && nodeSpaceId !== targetProjectId) {
        throw new NotFoundException({
          statusCode: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: `Document ${pageId} not found`,
        });
      }
      projectId = nodeSpaceId;
    }
  }

  if (record) {
    const recordSpaceId = getRecordSpaceId(record);
    if (targetProjectId && recordSpaceId !== targetProjectId) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Document ${pageId} not found`,
      });
    }
    projectId = recordSpaceId;
    rootDoc = record;
  } else if (!projectId) {
    const [space, project] = await Promise.all([
      prisma.space?.findUnique
        ? Promise.resolve(
            prisma.space.findUnique({ where: { id: pageId } }),
          ).catch(() => null)
        : Promise.resolve(null),
      prisma.project?.findUnique
        ? Promise.resolve(
            prisma.project.findUnique({ where: { id: pageId } }),
          ).catch(() => null)
        : Promise.resolve(null),
    ]);
    if (space) projectId = space.id;
    else if (project) projectId = project.id;
  } else if (targetProjectId && pageId !== targetProjectId) {
    throw new NotFoundException({
      statusCode: 404,
      code: 'RESOURCE_NOT_FOUND',
      message: `Document ${pageId} not found`,
    });
  }

  if (!projectId) return { files: [] };

  const shouldHydrate = Boolean(options?.includeContent);
  const canonicalPageId =
    (record as { pageId?: string | null } | null)?.pageId ||
    (rootDoc as { pageId?: string | null } | null)?.pageId ||
    (pageId !== projectId ? pageId : undefined);
  const pageFilter = canonicalPageId ? { pageId: canonicalPageId } : {};

  const [rawNodes, rawAllDocs, rootDocIds] = await Promise.all([
    prisma.pageNode.findMany({
      where: { spaceId: projectId, ...pageFilter },
      orderBy: { sortOrder: 'asc' },
    }),
    prisma.pageDoc.findMany({
      where: { spaceId: projectId, ...pageFilter, deletedAt: null },
      select: {
        id: true,
        spaceId: true,
        pageId: true,
        lastKnownPath: true,
        inStorage: true,
        sizeBytes: true,
        createdAt: true,
        updatedAt: true,
        ...(shouldHydrate ? { lines: true } : {}),
      },
      orderBy: { createdAt: 'asc' },
    }),
    resolveSpaceRootDocIds(prisma, projectId, canonicalPageId),
  ]);

  const nodes = filterRecordsByPageScope(rawNodes, canonicalPageId, projectId);
  const allDocs = filterRecordsByPageScope(
    rawAllDocs,
    canonicalPageId,
    projectId,
  );

  const docMap = new Map(allDocs.map((d) => [d.id, d]));
  const filteredNodes = nodes.filter(
    (node) => node.type === 'DOC' && (!node.docId || docMap.has(node.docId)),
  );

  const files = await mapWithConcurrency(
    filteredNodes,
    HYDRATION_CONCURRENCY,
    async (node) => {
      const cleanName = node.path.replace(/^\//, '') || node.name || 'main.tex';
      const targetDoc = node.docId ? docMap.get(node.docId) : null;
      const isRootDoc = Boolean(node.docId && rootDocIds.has(node.docId));
      let content = '';
      if (shouldHydrate && targetDoc) {
        const docLines = await hydratePageDocLines(docstoreService, {
          id: targetDoc.id,
          spaceId: getRecordSpaceId(targetDoc) || projectId,
          lines:
            'lines' in targetDoc && Array.isArray(targetDoc.lines)
              ? targetDoc.lines
              : [],
          inStorage: targetDoc.inStorage,
        });
        content = docLines.join('\n');
      }
      return {
        id: node.docId || node.id,
        nodeId: node.id,
        name: cleanName,
        title: cleanName,
        path: node.path,
        isRootDoc,
        content,
        type: 'file',
        size: targetDoc?.sizeBytes ?? 0,
        pageId,
        createdAt: node.createdAt.toISOString(),
        updatedAt: node.updatedAt.toISOString(),
      };
    },
  );

  if (files.length === 0 && rootDoc && !isRecordDeleted(rootDoc)) {
    const rootDocPath =
      rootDoc.lastKnownPath ||
      (rootDoc as { path?: string }).path ||
      'main.tex';
    const cleanName = rootDocPath.replace(/^\//, '') || 'main.tex';
    let content = '';
    if (shouldHydrate) {
      const rootLines = await hydratePageDocLines(docstoreService, rootDoc);
      content = rootLines.join('\n');
    }
    files.push({
      id: rootDoc.id,
      nodeId: rootDoc.id,
      name: cleanName,
      title: cleanName,
      path: rootDocPath,
      isRootDoc: true,
      content,
      type: 'file',
      size: rootDoc.sizeBytes || 0,
      pageId,
      createdAt: rootDoc.createdAt.toISOString(),
      updatedAt: rootDoc.updatedAt.toISOString(),
    });
  }

  return { files };
}

export async function formatRootNodesAsProjectPages(
  docstoreService: DocstoreService,
  projectId: string,
  authorName: string,
  rootNodes: Array<PageNode & { doc: PageDoc | null }>,
  search?: string,
) {
  let pages = await mapWithConcurrency(
    rootNodes,
    HYDRATION_CONCURRENCY,
    async (node) => {
      const d = node.doc;
      const ranges = (
        d?.ranges && typeof d.ranges === 'object' ? d.ranges : {}
      ) as PageDocRanges;
      const docFallbackPath =
        d?.lastKnownPath ?? (d as { path?: string } | null)?.path;
      const title =
        (ranges as Record<string, unknown>)?.title &&
        typeof (ranges as Record<string, unknown>).title === 'string'
          ? ((ranges as Record<string, unknown>).title as string)
          : node.name || docFallbackPath?.replace(/^\//, '') || 'Untitled';
      const docLines = d
        ? await hydratePageDocLines(docstoreService, {
            id: d.id,
            spaceId: getRecordSpaceId(d) || projectId,
            lines: d.lines,
            inStorage: d.inStorage,
          })
        : [];
      const content = docLines.join('\n');
      const pageLabels = Array.isArray(ranges.labels) ? ranges.labels : [];
      const pageStatus = ranges.status || 'published';
      const pageDescription = ranges.description || '';
      const resolvedId = d?.id || node.docId || node.id;

      return {
        id: resolvedId,
        title,
        description: pageDescription,
        content,
        status: pageStatus,
        projectId,
        author: { name: authorName },
        labels: pageLabels,
        mainFile: { id: resolvedId, title },
        mainFileId: resolvedId,
        rootPageId: resolvedId,
        version: d?.version ?? 1,
        rev: d?.rev ?? 1,
        createdAt: d?.createdAt?.toISOString() ?? node.createdAt.toISOString(),
        updatedAt: d?.updatedAt?.toISOString() ?? node.updatedAt.toISOString(),
      };
    },
  );

  if (search && search.trim()) {
    const query = search.trim().toLowerCase();
    pages = pages.filter((p) => p.title.toLowerCase().includes(query));
  }

  return pages;
}
