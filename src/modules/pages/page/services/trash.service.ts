/**
 * modules/pages/page/services/trash.service.ts
 * Domain service handling Page & file soft-deletion (using O(1) set-based SQL path sync),
 * trash listing, bounded-concurrency restore, and permanent purge.
 */

import {
  BadRequestException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { PrismaService, isUuid } from '@/core';
import {
  NodePathVo,
  PageDomainEventBus,
  getRecordSpaceId,
  resolveActiveProjectId,
  resolveSpaceRootDocIds,
} from '@/modules/pages/core';
import { DocstoreService, ScopeRepository } from '@/modules/pages/docstore';
import {
  getDeletedFilesInSpace,
  getTrashPagesInSpace,
  purgePagePermanentlyInSpace,
  restoreDeletedDocOrFile,
} from './page-trash.helper';

@Injectable()
export class PageTrashService {
  private readonly logger = new Logger(PageTrashService.name);
  private readonly pageScopeRepo: ScopeRepository;
  private readonly domainEventBus: PageDomainEventBus;

  constructor(
    private readonly prisma: PrismaService,
    private readonly docstoreService: DocstoreService,
    @Optional() pageScopeRepo?: ScopeRepository,
    @Optional() domainEventBus?: PageDomainEventBus,
    @Optional() private readonly eventEmitter?: EventEmitter2,
  ) {
    this.pageScopeRepo = pageScopeRepo ?? new ScopeRepository(prisma);
    this.domainEventBus = domainEventBus ?? new PageDomainEventBus();
  }

  public async deletePage(
    pageId: string,
    authorizedProjectId?: string | { id: string } | null,
  ) {
    if (!isUuid(pageId)) {
      throw new BadRequestException('Invalid page ID');
    }
    const targetProjectId = resolveActiveProjectId(authorizedProjectId);
      const pageRow = this.prisma.page?.findUnique
        ? await Promise.resolve(
            this.prisma.page.findUnique({
              where: { id: pageId },
              select: {
                id: true,
                spaceId: true,
                rootDocId: true,
                deletedAt: true,
              },
            }),
          ).catch(() => null)
        : null;
      const doc = targetProjectId
        ? await this.pageScopeRepo.findDocInProject(targetProjectId, pageId)
        : await this.prisma.pageDoc.findUnique({ where: { id: pageId } });

      if (
        pageRow &&
        (!targetProjectId ||
          !pageRow.spaceId ||
          pageRow.spaceId === targetProjectId)
      ) {
        const aggregateSpaceId = pageRow.spaceId || targetProjectId || '';
        const canUseBulkSql =
          typeof (this.prisma as { $executeRaw?: unknown }).$executeRaw ===
            'function' &&
          isUuid(pageRow.id) &&
          (!aggregateSpaceId || isUuid(aggregateSpaceId));

        const [activeDocs, activeFiles, pageNodes] = await Promise.all([
          this.prisma.pageDoc?.findMany
            ? Promise.resolve(
                this.prisma.pageDoc.findMany({
                  where: {
                    pageId: pageRow.id,
                    ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
                    deletedAt: null,
                  },
                  select: { id: true },
                }),
              ).catch(() => [])
            : Promise.resolve([]),
          this.prisma.pageFile?.findMany
            ? Promise.resolve(
                this.prisma.pageFile.findMany({
                  where: {
                    pageId: pageRow.id,
                    ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
                    deletedAt: null,
                  },
                  select: { id: true },
                }),
              ).catch(() => [])
            : Promise.resolve([]),
          !canUseBulkSql && this.prisma.pageNode?.findMany
            ? Promise.resolve(
                this.prisma.pageNode.findMany({
                  where: {
                    pageId: pageRow.id,
                    ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
                  },
                  select: { id: true, path: true, docId: true, fileId: true },
                }),
              ).catch(() => [])
            : Promise.resolve([]),
        ]);
        const deletedDocIds = (activeDocs || []).map((d) => d.id);
        const deletedFileIds = (activeFiles || []).map((f) => f.id);
        const deletedAt = new Date();

        const runSoftDelete = async (
          tx: Pick<
            PrismaService,
            '$executeRaw' | 'page' | 'pageDoc' | 'pageFile'
          >,
        ) => {
          if (canUseBulkSql) {
            const scopedSpaceId = aggregateSpaceId || null;
            await tx.$executeRaw`
              UPDATE page_docs d
              SET last_known_path = CASE WHEN LENGTH(n.path) > 1 THEN SUBSTRING(n.path FROM 2) ELSE d.last_known_path END,
                  deleted_at = COALESCE(d.deleted_at, ${deletedAt}),
                  updated_at = ${deletedAt}
              FROM page_nodes n
              WHERE n.doc_id = d.id
                AND n.page_id = ${pageRow.id}::uuid
                AND (${scopedSpaceId}::uuid IS NULL OR d.space_id = ${scopedSpaceId}::uuid)
            `;
            await tx.$executeRaw`
              UPDATE page_files f
              SET last_known_path = CASE WHEN LENGTH(n.path) > 1 THEN SUBSTRING(n.path FROM 2) ELSE f.last_known_path END,
                  deleted_at = COALESCE(f.deleted_at, ${deletedAt}),
                  updated_at = ${deletedAt}
              FROM page_nodes n
              WHERE n.file_id = f.id
                AND n.page_id = ${pageRow.id}::uuid
                AND (${scopedSpaceId}::uuid IS NULL OR f.space_id = ${scopedSpaceId}::uuid)
            `;
          } else {
            const pathSyncOps: Promise<unknown>[] = [];
            for (const n of pageNodes || []) {
              const relPath = NodePathVo.toRelative(n.path || '');
              if (!relPath) continue;
              if (n.docId && tx.pageDoc?.updateMany) {
                pathSyncOps.push(
                  Promise.resolve(
                    tx.pageDoc.updateMany({
                      where: { id: n.docId, spaceId: aggregateSpaceId },
                      data: { lastKnownPath: relPath },
                    }),
                  ),
                );
              } else if (n.fileId && tx.pageFile?.updateMany) {
                pathSyncOps.push(
                  Promise.resolve(
                    tx.pageFile.updateMany({
                      where: { id: n.fileId, spaceId: aggregateSpaceId },
                      data: { lastKnownPath: relPath },
                    }),
                  ),
                );
              }
            }
            if (pathSyncOps.length > 0) await Promise.all(pathSyncOps);
          }

          await tx.page.updateMany({
            where: {
              id: pageRow.id,
              ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
            },
            data: { deletedAt },
          });
          await tx.pageDoc.updateMany({
            where: {
              pageId: pageRow.id,
              ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
              deletedAt: null,
            },
            data: { deletedAt },
          });
          if (tx.pageFile?.updateMany) {
            await tx.pageFile.updateMany({
              where: {
                pageId: pageRow.id,
                ...(aggregateSpaceId ? { spaceId: aggregateSpaceId } : {}),
                deletedAt: null,
              },
              data: { deletedAt },
            });
          }
        };

        if (typeof this.prisma.$transaction === 'function') {
          await this.prisma.$transaction(async (tx) => runSoftDelete(tx));
        } else {
          await runSoftDelete(this.prisma);
        }

        if (aggregateSpaceId && deletedDocIds.length > 0) {
          await this.domainEventBus.publish({
            type: 'manuscript.nodes.deleted',
            projectId: aggregateSpaceId,
            deletedDocIds,
            deletedFileIds,
            hadRootDoc: true,
            occurredAt: Date.now(),
          });
        }

        if (aggregateSpaceId) {
          this.eventEmitter?.emit('pages.file-tree.change', {
            projectId: aggregateSpaceId,
            pageId: pageRow.id,
            change: { action: 'delete', node: { id: pageRow.id } },
          });
        }
        return { success: true };
      }

      if (doc) {
        const docProjectId = getRecordSpaceId(doc);
        const rootDocIds = await resolveSpaceRootDocIds(
          this.prisma,
          docProjectId,
          doc.pageId,
        );
        const deletedRootDoc = rootDocIds.has(doc.id);

        const existingDocNode = this.prisma.pageNode?.findFirst
          ? await Promise.resolve(
              this.prisma.pageNode.findFirst({
                where: {
                  spaceId: docProjectId,
                  OR: [{ docId: doc.id }, { id: pageId }],
                },
                select: { path: true },
              }),
            ).catch(() => null)
          : null;
        const preservedRelPath = existingDocNode?.path
          ? NodePathVo.toRelative(existingDocNode.path)
          : undefined;

        await Promise.all([
          this.docstoreService.patchDoc(docProjectId, doc.id, {
            deleted: true,
            deletedAt: new Date().toISOString(),
            ...(preservedRelPath ? { path: preservedRelPath } : {}),
          }),
          this.prisma.pageNode
            .deleteMany({
              where: {
                spaceId: docProjectId,
                OR: [{ docId: doc.id }, { id: pageId }],
              },
            })
            .catch(() => null),
        ]);

        if (deletedRootDoc) {
          const docPageId = doc.pageId;
          if (this.prisma.page?.updateMany) {
            await Promise.resolve(
              this.prisma.page.updateMany({
                where: {
                  spaceId: docProjectId,
                  ...(docPageId ? { id: docPageId } : {}),
                  rootDocId: doc.id,
                },
                data: { rootDocId: null },
              }),
            ).catch(() => null);
          }
          const nextRootCandidate = await this.prisma.pageNode
            .findFirst({
              where: {
                spaceId: docProjectId,
                ...(docPageId ? { pageId: docPageId } : {}),
                type: 'DOC',
                name: { endsWith: '.tex' },
              },
              orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }],
            })
            .catch(() => null);
          if (nextRootCandidate?.docId && this.prisma.page?.updateMany) {
            await Promise.resolve(
              this.prisma.page.updateMany({
                where: {
                  spaceId: docProjectId,
                  id: docPageId || nextRootCandidate.pageId,
                },
                data: { rootDocId: nextRootCandidate.docId },
              }),
            ).catch(() => null);
          }
        }

        await this.domainEventBus.publish({
          type: 'manuscript.nodes.deleted',
          projectId: docProjectId,
          deletedDocIds: [doc.id],
          deletedFileIds: [],
          hadRootDoc: deletedRootDoc,
          occurredAt: Date.now(),
        });

        this.eventEmitter?.emit('pages.file-tree.change', {
          projectId: docProjectId,
          change: { action: 'delete', node: { id: pageId, docId: doc.id } },
        });
      }
    return { success: true };
  }

  public async getDeletedFiles(
    pageId: string,
    authorizedProjectId?: string | { id: string } | null,
  ) {
    return getDeletedFilesInSpace(this.prisma, pageId, authorizedProjectId);
  }

  public async getTrashPages(spaceId: string) {
    return getTrashPagesInSpace(this.prisma, spaceId);
  }

  public async restorePage(
    pageId: string,
    authorizedProjectId?: string | { id: string } | null,
  ) {
    if (!isUuid(pageId)) {
      throw new BadRequestException('A valid UUID is required for pageId');
    }
    const targetProjectId = resolveActiveProjectId(authorizedProjectId);
    return restoreDeletedDocOrFile(
      this.prisma,
      this.docstoreService,
      this.eventEmitter,
      pageId,
      targetProjectId,
    );
  }

  public async purgePagePermanently(
    pageId: string,
    authorizedProjectId?: string | { id: string } | null,
  ) {
    return purgePagePermanentlyInSpace(
      this.prisma,
      this.domainEventBus,
      this.eventEmitter,
      pageId,
      authorizedProjectId,
    );
  }
}
