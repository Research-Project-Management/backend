/**
 * modules/pages/core/utils/page-scope.ts
 * Canonical Page Aggregate Root resolution helpers ensuring every child entity
 * (`page_nodes`, `page_docs`, `page_files`, `page_snapshots`, review items)
 * persists a valid non-null `pageId` scoped to `spaceId`.
 */

import { PageStatus } from '@prisma/client';
import { isUuid, type PrismaService } from '@/core';

/**
 * Single authoritative check for whether a spaceId represents a user's Personal Space.
 */
export function isPersonalSpaceId(
  spaceId: string | null | undefined,
  userId: string | null | undefined,
): boolean {
  if (!spaceId || !userId) return false;
  return isUuid(spaceId) && spaceId.toLowerCase() === userId.toLowerCase();
}

export interface PageScopeDbClient {
  page?: {
    findUnique?(args: {
      where: { id: string };
      select?: {
        id?: boolean;
        spaceId?: boolean;
        rootDocId?: boolean;
        deletedAt?: boolean;
      };
    }): PromiseLike<{
      id: string;
      spaceId?: string;
      rootDocId?: string | null;
      deletedAt?: Date | null;
    } | null>;

    findFirst?(args: {
      where: { spaceId: string; deletedAt: null };
      orderBy?: { createdAt: 'asc' | 'desc' };
      select?: { id?: boolean; rootDocId?: boolean };
    }): PromiseLike<{
      id: string;
      spaceId?: string;
      rootDocId?: string | null;
    } | null>;

    findMany?(args: {
      where: { spaceId: string; deletedAt: null; rootDocId: { not: null } };
      select: { rootDocId: boolean };
    }): PromiseLike<Array<{ rootDocId?: string | null }>>;

    create?(args: {
      data: {
        id: string;
        spaceId: string;
        rootDocId: null;
        title: string;
        status: PageStatus;
        compiler: string;
        texlive: string;
        spellLang: string;
      };
      select?: { id: boolean };
    }): PromiseLike<{ id: string }>;

    upsert?(args: {
      where: { id: string };
      create: {
        id: string;
        spaceId: string;
        rootDocId: null;
        title: string;
        status: PageStatus;
        compiler: string;
        texlive: string;
        spellLang: string;
      };
      update: Record<string, never>;
      select?: { id: boolean };
    }): PromiseLike<{ id: string }>;
  };
  pageDoc?: {
    findUnique?(args: {
      where: { id: string };
      select?: { id?: boolean; spaceId?: boolean; pageId?: boolean };
    }): PromiseLike<{
      id: string;
      spaceId?: string;
      pageId?: string | null;
    } | null>;

    findFirst?(args: {
      where: { id: string; spaceId: string; deletedAt: null };
      select?: { id?: boolean; pageId?: boolean };
    }): PromiseLike<{
      id: string;
      spaceId?: string;
      pageId?: string | null;
    } | null>;
  };
}

/**
 * Resolves a valid canonical `Page.id` belonging to `spaceId`.
 * When callers omit `pageId` (or pass a `PageDoc.id` or space UUID), this resolves:
 *   1. Exact `Page.id` in `spaceId`
 *   2. `PageDoc.pageId` if `candidatePageId` refers to an existing `PageDoc`
 *   3. Earliest non-deleted `Page` in `spaceId`
 *   4. Auto-provisions a default `Page` row (`id: preferredPageId || spaceId`) when
 *      `autoCreate !== false` and a `prisma.page` delegate is available.
 * Safe with lightweight Jest mocks where `prisma.page` may be undefined.
 */
export async function ensureCanonicalPageId(
  db: PageScopeDbClient | null | undefined,
  spaceId: string,
  candidatePageId?: string | null,
  options?: {
    preferredPageId?: string | null;
    title?: string;
    autoCreate?: boolean;
  },
): Promise<string> {
  const trimmedCandidate = candidatePageId?.trim() || undefined;
  if (trimmedCandidate && isUuid(trimmedCandidate)) {
    if (!db?.page?.findUnique) {
      return trimmedCandidate;
    }
    const directPage = await Promise.resolve(
      db.page.findUnique({
        where: { id: trimmedCandidate },
        select: { id: true, spaceId: true, deletedAt: true },
      }),
    ).catch(() => null);
    if (
      directPage?.id &&
      !directPage.deletedAt &&
      (!directPage.spaceId || directPage.spaceId === spaceId)
    ) {
      return directPage.id;
    }

    if (db.pageDoc?.findFirst) {
      const childDoc = await Promise.resolve(
        db.pageDoc.findFirst({
          where: { id: trimmedCandidate, spaceId, deletedAt: null },
          select: { id: true, pageId: true },
        }),
      ).catch(() => null);
      if (childDoc?.pageId) {
        return childDoc.pageId;
      }
    }
  }

  if (!db?.page) {
    return trimmedCandidate || options?.preferredPageId || spaceId;
  }

  if (db.page.findFirst) {
    const existingActivePage = await Promise.resolve(
      db.page.findFirst({
        where: { spaceId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      }),
    ).catch(() => null);
    if (existingActivePage?.id) {
      return existingActivePage.id;
    }
  }

  if (options?.autoCreate === false || !isUuid(spaceId)) {
    return (
      (trimmedCandidate && trimmedCandidate !== spaceId
        ? trimmedCandidate
        : undefined) ||
      options?.preferredPageId ||
      spaceId
    );
  }

  const targetPageId =
    options?.preferredPageId && isUuid(options.preferredPageId)
      ? options.preferredPageId
      : spaceId;

  const pageData = {
    id: targetPageId,
    spaceId,
    rootDocId: null,
    title: options?.title || 'Untitled',
    status: PageStatus.draft,
    compiler: 'pdflatex',
    texlive: '2025',
    spellLang: 'en_US',
  };

  if (db.page.upsert) {
    const upserted = await Promise.resolve(
      db.page.upsert({
        where: { id: targetPageId },
        create: pageData,
        update: {},
        select: { id: true },
      }),
    ).catch(() => null);
    if (upserted?.id) {
      return upserted.id;
    }
  } else if (db.page.create) {
    const created = await Promise.resolve(
      db.page.create({
        data: pageData,
        select: { id: true },
      }),
    ).catch(() => null);
    if (created?.id) {
      return created.id;
    }
  }

  return targetPageId;
}

/**
 * Resolves all active `rootDocId`s belonging to Pages in `spaceId` (or a single `pageId`).
 */
export async function resolveSpaceRootDocIds(
  db:
    | Pick<PageScopeDbClient, 'page'>
    | Pick<PrismaService, 'page'>
    | null
    | undefined,
  spaceId: string,
  pageId?: string | null,
): Promise<Set<string>> {
  const rootDocIds = new Set<string>();
  if (!db?.page) return rootDocIds;

  const explicitPageId = pageId && isUuid(pageId) ? pageId : undefined;

  if (explicitPageId && db.page.findUnique) {
    const pageRow = await Promise.resolve(
      db.page.findUnique({
        where: { id: explicitPageId },
        select: { spaceId: true, rootDocId: true, deletedAt: true },
      }),
    ).catch(() => null);
    if (pageRow) {
      if (
        !pageRow.deletedAt &&
        (!pageRow.spaceId || pageRow.spaceId === spaceId) &&
        pageRow.rootDocId
      ) {
        rootDocIds.add(pageRow.rootDocId);
      }
      return rootDocIds;
    }
    if (explicitPageId !== spaceId) {
      return rootDocIds;
    }
  }

  const pageFindMany = (
    db.page as {
      findMany?: (args: {
        where: Record<string, unknown>;
        select: Record<string, boolean>;
      }) => Promise<Array<{ rootDocId?: string | null }>>;
    }
  ).findMany;

  if (pageFindMany) {
    const pages = await Promise.resolve(
      pageFindMany({
        where: { spaceId, deletedAt: null, rootDocId: { not: null } },
        select: { rootDocId: true },
      }),
    ).catch(() => []);
    for (const p of pages || []) {
      if (p?.rootDocId) rootDocIds.add(p.rootDocId);
    }
  } else if (db.page.findFirst) {
    const firstPage = await Promise.resolve(
      db.page.findFirst({
        where: { spaceId, deletedAt: null },
        orderBy: { createdAt: 'asc' },
        select: { rootDocId: true },
      }),
    ).catch(() => null);
    if (firstPage?.rootDocId) {
      rootDocIds.add(firstPage.rootDocId);
    }
  }

  return rootDocIds;
}

/**
 * Resolves canonical `(spaceId, pageId)` coordinates from Nest route params,
 * query params, `@ResolvedProject()`, and guard-attached request context.
 */
export function resolvePageControllerCoordinates(
  params: {
    spaceId?: string;
    projectId?: string;
    pageId?: string;
    docId?: string;
  },
  resolvedProject?: string | { id?: string; spaceId?: string } | null,
  queryPageId?: string,
  req?: unknown,
): { spaceId: string; pageId?: string } {
  const reqCtx =
    req && typeof req === 'object'
      ? (req as { resolvedSpaceId?: unknown; resolvedPageId?: unknown })
      : undefined;
  const reqSpaceId =
    typeof reqCtx?.resolvedSpaceId === 'string'
      ? reqCtx.resolvedSpaceId.trim() || undefined
      : undefined;
  const reqPageId =
    typeof reqCtx?.resolvedPageId === 'string'
      ? reqCtx.resolvedPageId.trim() || undefined
      : undefined;
  const authorized =
    typeof resolvedProject === 'string'
      ? resolvedProject.trim() || undefined
      : (resolvedProject?.spaceId ?? resolvedProject?.id)?.trim() || undefined;
  const spaceId =
    authorized ||
    reqSpaceId ||
    params.spaceId ||
    params.projectId ||
    params.pageId ||
    params.docId ||
    '';
  const cleanQueryPageId = queryPageId?.trim() || undefined;
  const cleanParamPageId = params.pageId?.trim() || undefined;
  const cleanParamDocId = params.docId?.trim() || undefined;
  const pageId =
    cleanQueryPageId ||
    cleanParamPageId ||
    cleanParamDocId ||
    reqPageId ||
    (authorized && params.spaceId && params.spaceId !== authorized
      ? params.spaceId
      : undefined) ||
    (authorized && params.projectId && params.projectId !== authorized
      ? params.projectId
      : undefined);
  return { spaceId, pageId };
}

export function resolveActiveProjectId(
  spaceOrProject?: string | { id: string; spaceId?: string } | null,
): string | undefined {
  if (!spaceOrProject) return undefined;
  if (typeof spaceOrProject === 'string') return spaceOrProject;
  return spaceOrProject.spaceId ?? spaceOrProject.id;
}

export function getRecordSpaceId(
  record?: { spaceId?: string; projectId?: string } | null,
): string {
  return record?.spaceId ?? record?.projectId ?? '';
}

export function isRecordDeleted(
  record?: { deletedAt?: Date | null; deleted?: boolean } | null,
): boolean {
  return Boolean(record?.deletedAt ?? record?.deleted);
}

/**
 * Isolates VFS nodes, docs, and binary files to a specific Page inside a Space
 * while preserving backward compatibility for legacy single-page spaces where `pageId` is null.
 */
export function filterRecordsByPageScope<
  T extends { pageId?: string | null; id?: string; docId?: string | null },
>(
  records: readonly T[],
  pageId?: string | null,
  _spaceId?: string | null,
): T[] {
  if (!pageId) {
    return [...records];
  }
  const hasAnyScopedRecord = records.some((r) => Boolean(r.pageId));
  if (!hasAnyScopedRecord) {
    return [...records];
  }
  const exactMatches = records.filter(
    (r) => r.pageId === pageId || r.id === pageId || r.docId === pageId,
  );
  if (exactMatches.length > 0) {
    return records.filter(
      (r) =>
        r.pageId === pageId ||
        (r.pageId == null && (r.id === pageId || r.docId === pageId)),
    );
  }
  return records.filter((r) => r.pageId == null);
}

export async function resolveCanonicalPageId(
  prisma: PrismaService,
  spaceId: string,
  candidateId?: string | null,
): Promise<string | undefined> {
  if (!candidateId || !isUuid(candidateId) || candidateId === spaceId) {
    return undefined;
  }
  const [page, doc, node] = await Promise.all([
    prisma.page?.findUnique
      ? Promise.resolve(
          prisma.page.findUnique({
            where: { id: candidateId },
            select: { id: true, spaceId: true, deletedAt: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.pageDoc?.findFirst
      ? Promise.resolve(
          prisma.pageDoc.findFirst({
            where: { id: candidateId, spaceId, deletedAt: null },
            select: { id: true, pageId: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.pageNode?.findFirst
      ? Promise.resolve(
          prisma.pageNode.findFirst({
            where: { id: candidateId, spaceId },
            select: { pageId: true, docId: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  if (page?.id && page.spaceId === spaceId && !page.deletedAt) {
    return page.id;
  }
  if (doc) {
    return (doc as { pageId?: string | null }).pageId || doc.id;
  }
  if (node) {
    return (
      (node as { pageId?: string | null }).pageId || node.docId || undefined
    );
  }
  return undefined;
}

export async function resolveProjectIdByEntityId(
  prisma: PrismaService,
  entityId: string,
): Promise<string | null> {
  if (!isUuid(entityId)) return null;
  const [page, doc, node, space, project] = await Promise.all([
    prisma.page?.findUnique
      ? Promise.resolve(
          prisma.page.findUnique({
            where: { id: entityId },
            select: { spaceId: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.pageDoc?.findUnique
      ? Promise.resolve(
          prisma.pageDoc.findUnique({
            where: { id: entityId },
            select: { spaceId: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.pageNode?.findFirst
      ? Promise.resolve(
          prisma.pageNode.findFirst({
            where: {
              OR: [
                { id: entityId },
                { docId: entityId },
                { spaceId: entityId },
              ],
            },
            select: { spaceId: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.space?.findUnique
      ? Promise.resolve(
          prisma.space.findUnique({
            where: { id: entityId },
            select: { id: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
    prisma.project?.findUnique
      ? Promise.resolve(
          prisma.project.findUnique({
            where: { id: entityId },
            select: { id: true },
          }),
        ).catch(() => null)
      : Promise.resolve(null),
  ]);

  const pageSpaceId = getRecordSpaceId(page);
  if (pageSpaceId) return pageSpaceId;
  const docSpaceId = getRecordSpaceId(doc);
  if (docSpaceId) return docSpaceId;
  const nodeSpaceId = getRecordSpaceId(node);
  if (nodeSpaceId) return nodeSpaceId;
  if (space?.id) return space.id;
  return project?.id ?? null;
}

export function isPrismaUniqueConstraintError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const candidate = err as { code?: unknown; message?: unknown };
  return (
    candidate.code === 'P2002' ||
    (typeof candidate.message === 'string' &&
      candidate.message.includes('P2002'))
  );
}
