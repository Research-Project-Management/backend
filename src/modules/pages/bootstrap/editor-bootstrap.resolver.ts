/**
 * modules/pages/bootstrap/editor-bootstrap.resolver.ts
 * Coalescing, deadline guards, and O(F) indexed page/tree/doc resolution helpers for EditorBootstrapService.
 */

import { NotFoundException } from '@nestjs/common';
import { PageDoc, PageNode } from '@prisma/client';
import { PrismaService, isUuid } from '@/core';
import { isRecordDeleted } from '@/modules/pages/core';
import { findPageRecordWithNode } from '@/modules/pages/docstore';
import { PageNodeEntity } from '@/modules/pages/structure';
import type {
  BootstrapEditorParams,
  EditorBootstrapDegradedBranch,
  EditorBootstrapTreeNodeDto,
} from './editor-bootstrap.types';

export type PageDocWithNode = PageDoc & { node: PageNode | null };

export const PAGE_ROW_SELECT = {
  id: true,
  rootDocId: true,
  title: true,
  description: true,
  status: true,
  compiler: true,
  texlive: true,
  spellLang: true,
  spaceId: true,
  deletedAt: true,
} as const;

export type SelectedBootstrapPageRow = {
  id: string;
  rootDocId: string | null;
  title: string;
  description: string | null;
  status: string;
  compiler: string;
  texlive: string;
  spellLang: string;
  spaceId: string;
  deletedAt: Date | null;
};

export class BranchDeadlineError extends Error {
  constructor(
    public readonly branch: EditorBootstrapDegradedBranch,
    public readonly timeoutMs: number,
  ) {
    super(
      `Editor bootstrap branch "${branch}" exceeded ${timeoutMs}ms deadline`,
    );
    this.name = 'BranchDeadlineError';
  }
}

export class SingleFlightCoalescer {
  private readonly inFlight = new Map<string, Promise<unknown>>();

  public run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const existing = this.inFlight.get(key);
    if (existing) return existing as Promise<T>;
    const promise = Promise.resolve()
      .then(fn)
      .finally(() => {
        if (this.inFlight.get(key) === promise) {
          this.inFlight.delete(key);
        }
      });
    this.inFlight.set(key, promise);
    return promise;
  }
}

export async function withBranchDeadline<T>(
  promise: Promise<T>,
  timeoutMs: number,
  branch: EditorBootstrapDegradedBranch,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new BranchDeadlineError(branch, timeoutMs));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function matchesPageScope(
  candidate: PageDocWithNode,
  canonicalPageId: string,
  rootDocId: string,
): boolean {
  const candidatePageId = (candidate as { pageId?: string | null }).pageId;
  if (candidatePageId && candidatePageId !== canonicalPageId) return false;
  if (!candidatePageId && candidate.id !== rootDocId) return false;
  return true;
}

export async function resolveBootstrapWorkspaceRows(
  prisma: PrismaService,
  params: BootstrapEditorParams,
  spaceId: string,
): Promise<{
  projectRow: { id: string; name: string } | null;
  entryRecord: PageDocWithNode | null;
  entryPageId: string | null | undefined;
  validPageRow: SelectedBootstrapPageRow | null;
  canonicalPageId: string;
}> {
  const [projectRow, entryRecord, initialPageRow] = await Promise.all([
    Promise.resolve(
      prisma.project?.findUnique?.({
        where: { id: spaceId },
        select: { id: true, name: true },
      }),
    ).catch(() => null),
    findPageRecordWithNode(prisma, params.pageOrSpaceId, spaceId),
    params.pageOrSpaceId === spaceId
      ? Promise.resolve(
          prisma.page?.findFirst?.({
            where: { spaceId, deletedAt: null },
            orderBy: { createdAt: 'asc' },
            select: PAGE_ROW_SELECT,
          }),
        ).catch(() => null)
      : isUuid(params.pageOrSpaceId)
        ? Promise.resolve(
            prisma.page?.findUnique?.({
              where: { id: params.pageOrSpaceId },
              select: PAGE_ROW_SELECT,
            }),
          ).catch(() => null)
        : Promise.resolve(null),
  ]);

  if (params.pageOrSpaceId !== spaceId) {
    if (
      initialPageRow &&
      (isRecordDeleted(initialPageRow) || initialPageRow.spaceId !== spaceId)
    ) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Document ${params.pageOrSpaceId} not found`,
      });
    }
    if (!initialPageRow && isUuid(params.pageOrSpaceId)) {
      const entryMatchesParam =
        entryRecord &&
        !isRecordDeleted(entryRecord) &&
        (entryRecord.id === params.pageOrSpaceId ||
          entryRecord.node?.id === params.pageOrSpaceId ||
          (entryRecord as { pageId?: string | null }).pageId ===
            params.pageOrSpaceId);
      if (!entryMatchesParam) {
        throw new NotFoundException({
          statusCode: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: `Document ${params.pageOrSpaceId} not found`,
        });
      }
    }
  }

  const entryPageId = (entryRecord as { pageId?: string | null } | null)
    ?.pageId;
  const pageRow =
    initialPageRow &&
    !isRecordDeleted(initialPageRow) &&
    initialPageRow.spaceId === spaceId
      ? initialPageRow
      : entryPageId && isUuid(entryPageId)
        ? await Promise.resolve(
            prisma.page?.findUnique?.({
              where: { id: entryPageId },
              select: PAGE_ROW_SELECT,
            }),
          ).catch(() => null)
        : null;

  const validPageRow =
    pageRow && !isRecordDeleted(pageRow) && pageRow.spaceId === spaceId
      ? (pageRow as SelectedBootstrapPageRow)
      : null;

  const canonicalPageId =
    validPageRow?.id ||
    entryPageId ||
    (!isRecordDeleted(entryRecord) ? entryRecord?.id : undefined) ||
    spaceId;

  return {
    projectRow,
    entryRecord,
    entryPageId,
    validPageRow,
    canonicalPageId,
  };
}

export function indexScopedBootstrapNodes(
  scopedAllNodes: readonly PageNodeEntity[],
  pageRootDocId?: string | null,
): {
  validNodes: PageNodeEntity[];
  nodeByDocId: Map<string, PageNodeEntity>;
  deletedDocIds: Set<string>;
  rootNode: PageNodeEntity | undefined;
} {
  const validNodes: PageNodeEntity[] = [];
  const nodeByDocId = new Map<string, PageNodeEntity>();
  const deletedDocIds = new Set<string>();
  let flaggedRootNode: PageNodeEntity | undefined;
  let firstDocNode: PageNodeEntity | undefined;

  for (const node of scopedAllNodes) {
    if (node.isBackingAssetDeleted()) {
      if (node.docId && node.docDeletedAt) {
        deletedDocIds.add(node.docId);
      }
      continue;
    }
    validNodes.push(node);
    if (node.type === 'DOC' && node.docId) {
      if (!nodeByDocId.has(node.docId)) {
        nodeByDocId.set(node.docId, node);
      }
      if (!flaggedRootNode && node.isRootDoc) {
        flaggedRootNode = node;
      }
      if (!firstDocNode) {
        firstDocNode = node;
      }
    }
  }

  const rootNode =
    (pageRootDocId ? nodeByDocId.get(pageRootDocId) : undefined) ??
    flaggedRootNode ??
    firstDocNode;

  return { validNodes, nodeByDocId, deletedDocIds, rootNode };
}

export async function findStrictActiveDocCandidate(
  prisma: PrismaService,
  spaceId: string,
  canonicalPageId: string,
  explicitFileId: string,
  rootDocId: string,
): Promise<PageDocWithNode | null> {
  if (isUuid(explicitFileId)) {
    const candidate = await prisma.pageDoc
      .findFirst({
        where: {
          spaceId,
          pageId: canonicalPageId,
          deletedAt: null,
          OR: [{ id: explicitFileId }, { node: { id: explicitFileId } }],
        },
        include: { node: true },
      })
      .catch(() => null);
    if (!candidate) return null;
    return matchesPageScope(candidate, canonicalPageId, rootDocId)
      ? candidate
      : null;
  }

  const cleanPath = explicitFileId.replace(/^\/+/, '');
  const scopedCandidate = await prisma.pageDoc
    .findFirst({
      where: {
        spaceId,
        pageId: canonicalPageId,
        deletedAt: null,
        OR: [
          { node: { path: `/${cleanPath}` } },
          { lastKnownPath: `/${cleanPath}` },
          { lastKnownPath: cleanPath },
        ],
      },
      include: { node: true },
    })
    .catch(() => null);
  if (!scopedCandidate) return null;
  return matchesPageScope(scopedCandidate, canonicalPageId, rootDocId)
    ? scopedCandidate
    : null;
}

export function buildBootstrapTreeDto(
  validNodes: readonly PageNodeEntity[],
  rootRecord: PageDocWithNode,
  spaceId: string,
  canonicalPageId: string,
  mainFilePath: string,
  rootRecordPath: string,
): EditorBootstrapTreeNodeDto[] {
  if (validNodes.length > 0) {
    return validNodes.map((n): EditorBootstrapTreeNodeDto => ({
      id: n.id,
      spaceId: n.spaceId,
      pageId: n.pageId ?? canonicalPageId,
      parentId: n.parentId,
      type: n.type,
      name: n.name,
      path: n.path,
      depth: n.depth,
      docId: n.docId,
      fileId: n.fileId,
      isRootDoc: n.isRootDoc,
      sizeBytes: n.sizeBytes,
      hash: n.hash,
      rev: n.rev,
      sortOrder: n.sortOrder,
      createdAt: n.createdAt.toISOString(),
      updatedAt: n.updatedAt.toISOString(),
    }));
  }

  return [
    {
      id: rootRecord.node?.id || rootRecord.id,
      spaceId,
      pageId: canonicalPageId,
      parentId: null,
      type: 'DOC',
      name: mainFilePath,
      path: rootRecordPath.startsWith('/')
        ? rootRecordPath
        : `/${rootRecordPath}`,
      depth: 1,
      docId: rootRecord.id,
      fileId: null,
      isRootDoc: true,
      sizeBytes: rootRecord.sizeBytes || 0,
      hash: rootRecord.hash ?? null,
      rev: rootRecord.rev ?? 1,
      sortOrder: 0,
      createdAt:
        rootRecord.createdAt instanceof Date
          ? rootRecord.createdAt.toISOString()
          : rootRecord.createdAt,
      updatedAt:
        rootRecord.updatedAt instanceof Date
          ? rootRecord.updatedAt.toISOString()
          : rootRecord.updatedAt,
    },
  ];
}
