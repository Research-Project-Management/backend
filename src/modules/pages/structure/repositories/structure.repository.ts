/**
 * modules/pages/structure/structure.repository.ts
 * Direct Injectable Repository for Page Virtual Tree & Hierarchy.
 */

import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '@/core';
import {
  NodePathVo,
  ensureCanonicalPageId,
  filterRecordsByPageScope,
} from '@/modules/pages/core';
import { CreateNodeParams } from '../domain/structure.ports';
import { PageNodeEntity } from '../domain/node.entity';
import {
  NODE_HYDRATION_INCLUDE,
  type HydratedPageNodeRow,
  ensurePrismaFolderChain,
  mapHydratedRowToPageNodeEntity,
} from './folder-chain';
import {
  deleteSubtreeHelper,
  moveSubtreeHelper,
  renameSingleNodeHelper,
} from './subtree-mutation';

export { ensurePrismaFolderChain };

@Injectable()
export class StructureRepository {
  constructor(private readonly prisma: PrismaService) {}

  public async createNode(params: CreateNodeParams): Promise<PageNodeEntity> {
    const depth = NodePathVo.depth(params.path);
    const canonicalPageId = await ensureCanonicalPageId(
      this.prisma,
      params.spaceId,
      params.pageId,
    );
    const created = await this.prisma.pageNode.create({
      data: {
        spaceId: params.spaceId,
        pageId: canonicalPageId,
        parentId: params.parentId || null,
        type: params.type,
        name: params.name,
        path: params.path,
        depth,
        docId: params.docId || null,
        fileId: params.fileId || null,
        sortOrder: params.sortOrder || 0,
      },
      include: NODE_HYDRATION_INCLUDE,
    });

    if (
      params.isRootDoc &&
      params.type === 'DOC' &&
      created.docId &&
      this.prisma.page?.updateMany
    ) {
      await Promise.resolve(
        this.prisma.page.updateMany({
          where: { id: canonicalPageId, spaceId: params.spaceId },
          data: { rootDocId: created.docId },
        }),
      ).catch(() => null);
    }

    return mapHydratedRowToPageNodeEntity(created, {
      isRootDoc: Boolean(params.isRootDoc && params.type === 'DOC'),
      sizeBytes: params.sizeBytes,
      hash: params.hash,
    });
  }

  public async findById(
    spaceId: string,
    nodeId: string,
  ): Promise<PageNodeEntity | null> {
    const raw = await this.prisma.pageNode.findFirst({
      where: {
        spaceId: spaceId,
        OR: [{ id: nodeId }, { docId: nodeId }, { fileId: nodeId }],
      },
      include: NODE_HYDRATION_INCLUDE,
    });
    if (raw) return mapHydratedRowToPageNodeEntity(raw);

    const byPage = await this.prisma.pageNode
      .findFirst({
        where: {
          pageId: spaceId,
          OR: [{ id: nodeId }, { docId: nodeId }, { fileId: nodeId }],
        },
        include: NODE_HYDRATION_INCLUDE,
      })
      .catch(() => null);
    return byPage ? mapHydratedRowToPageNodeEntity(byPage) : null;
  }

  public async findByPath(
    spaceId: string,
    path: string,
    pageId?: string | null,
  ): Promise<PageNodeEntity | null> {
    const normalized = NodePathVo.normalize(path);
    const trimmedPageId = pageId?.trim() || undefined;
    if (trimmedPageId) {
      const scoped = await this.prisma.pageNode.findFirst({
        where: { spaceId: spaceId, pageId: trimmedPageId, path: normalized },
        include: NODE_HYDRATION_INCLUDE,
      });
      return scoped ? mapHydratedRowToPageNodeEntity(scoped) : null;
    }
    const raw = await this.prisma.pageNode.findFirst({
      where: {
        OR: [
          { spaceId: spaceId, path: normalized },
          { pageId: spaceId, path: normalized },
        ],
      },
      include: NODE_HYDRATION_INCLUDE,
    });
    return raw ? mapHydratedRowToPageNodeEntity(raw) : null;
  }

  public async findByFileId(
    spaceId: string,
    fileId: string,
    pageId?: string | null,
  ): Promise<PageNodeEntity | null> {
    const trimmedPageId = pageId?.trim() || undefined;
    const raw = await this.prisma.pageNode.findFirst({
      where: {
        spaceId: spaceId,
        fileId,
        ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
      },
      include: NODE_HYDRATION_INCLUDE,
    });
    return raw ? mapHydratedRowToPageNodeEntity(raw) : null;
  }

  public async getAllNodes(
    spaceId: string,
    pageId?: string | null,
  ): Promise<PageNodeEntity[]> {
    const trimmedPageId = pageId?.trim() || undefined;
    const nodes = await this.prisma.pageNode.findMany({
      where: trimmedPageId
        ? { spaceId: spaceId, pageId: trimmedPageId }
        : { spaceId: spaceId },
      include: NODE_HYDRATION_INCLUDE,
      orderBy: [{ depth: 'asc' }, { sortOrder: 'asc' }, { name: 'asc' }],
    });
    const activeNodes = trimmedPageId
      ? nodes
      : nodes.filter((n) => !(n as HydratedPageNodeRow).page?.deletedAt);
    const scoped = trimmedPageId
      ? filterRecordsByPageScope(activeNodes, trimmedPageId, spaceId)
      : activeNodes;
    return scoped.map((n) =>
      mapHydratedRowToPageNodeEntity(n as HydratedPageNodeRow),
    );
  }

  public async getRootDoc(
    spaceId: string,
    pageId?: string | null,
  ): Promise<PageNodeEntity | null> {
    const trimmedPageId = pageId?.trim() || undefined;
    const pageRow =
      this.prisma.page?.findUnique || this.prisma.page?.findFirst
        ? await Promise.resolve(
            trimmedPageId && this.prisma.page.findUnique
              ? this.prisma.page.findUnique({
                  where: { id: trimmedPageId },
                  select: {
                    id: true,
                    spaceId: true,
                    rootDocId: true,
                    deletedAt: true,
                  },
                })
              : this.prisma.page.findFirst?.({
                  where: {
                    spaceId: spaceId,
                    ...(trimmedPageId ? { id: trimmedPageId } : {}),
                    deletedAt: null,
                  },
                  orderBy: { createdAt: 'asc' },
                  select: {
                    id: true,
                    spaceId: true,
                    rootDocId: true,
                    deletedAt: true,
                  },
                }),
          ).catch(() => null)
        : null;

    if (
      !pageRow ||
      pageRow.deletedAt ||
      (pageRow.spaceId && pageRow.spaceId !== spaceId) ||
      !pageRow.rootDocId
    ) {
      return null;
    }

    const rootNode = await this.prisma.pageNode.findFirst({
      where: {
        spaceId: spaceId,
        pageId: pageRow.id,
        docId: pageRow.rootDocId,
        type: 'DOC',
      },
      include: NODE_HYDRATION_INCLUDE,
    });
    return rootNode
      ? mapHydratedRowToPageNodeEntity(rootNode, { isRootDoc: true })
      : null;
  }

  public async setRootDoc(spaceId: string, nodeId: string): Promise<void> {
    const targetNode = await this.prisma.pageNode.findFirst({
      where: {
        spaceId: spaceId,
        OR: [{ id: nodeId }, { docId: nodeId }],
      },
    });

    if (!targetNode || !targetNode.docId) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'Node not found in project',
      });
    }

    const targetPageId =
      targetNode.pageId || (await ensureCanonicalPageId(this.prisma, spaceId));

    if (this.prisma.page?.updateMany) {
      await this.prisma.page.updateMany({
        where: { id: targetPageId, spaceId: spaceId },
        data: { rootDocId: targetNode.docId },
      });
    }
  }

  public async unsetRootDoc(
    spaceId: string,
    pageId?: string | null,
  ): Promise<void> {
    const trimmedPageId = pageId?.trim() || undefined;
    if (this.prisma.page?.updateMany) {
      await this.prisma.page.updateMany({
        where: {
          spaceId: spaceId,
          ...(trimmedPageId ? { id: trimmedPageId } : {}),
          rootDocId: { not: null },
        },
        data: { rootDocId: null },
      });
    }
  }

  public async moveSubtree(
    spaceId: string,
    sourcePath: string,
    destPath: string,
    newParentId: string | null,
    options?: { nodeId?: string; pageId?: string | null },
  ): Promise<void> {
    await moveSubtreeHelper(
      this.prisma,
      spaceId,
      sourcePath,
      destPath,
      newParentId,
      options,
    );
  }

  public async renameNode(
    spaceId: string,
    nodeId: string,
    newName: string,
    newPath: string,
  ): Promise<PageNodeEntity> {
    const normalizedNewPath = NodePathVo.normalize(newPath);
    if (typeof this.prisma.pageNode?.findFirst === 'function') {
      const existingTarget = await this.findById(spaceId, nodeId);
      if (!existingTarget) {
        throw new NotFoundException({
          statusCode: 404,
          code: 'RESOURCE_NOT_FOUND',
          message: 'Node not found in project',
        });
      }
      if (
        existingTarget.isFolder() &&
        existingTarget.path !== normalizedNewPath
      ) {
        await this.moveSubtree(
          spaceId,
          existingTarget.path,
          normalizedNewPath,
          existingTarget.parentId,
          { nodeId, pageId: existingTarget.pageId },
        );
        return (await this.findById(spaceId, nodeId))!;
      }
    }

    return await renameSingleNodeHelper(
      this.prisma,
      spaceId,
      nodeId,
      newName,
      normalizedNewPath,
    );
  }

  public async deleteSubtree(
    spaceId: string,
    path: string,
    pageId?: string | null,
  ): Promise<PageNodeEntity[]> {
    return await deleteSubtreeHelper(this.prisma, spaceId, path, pageId);
  }

  public async updateSortOrder(
    spaceId: string,
    nodeId: string,
    sortOrder: number,
  ): Promise<void> {
    const result = await this.prisma.pageNode.updateMany({
      where: { id: nodeId, spaceId: spaceId },
      data: { sortOrder },
    });
    if (result.count === 0) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'Node not found in project',
      });
    }
  }

  public async updateNodeFileId(
    spaceId: string,
    nodeId: string,
    fileId: string,
    sizeBytes?: number,
    hash?: string | null,
  ): Promise<PageNodeEntity> {
    const result = await this.prisma.pageNode.updateMany({
      where: { id: nodeId, spaceId: spaceId },
      data: {
        fileId,
      },
    });
    if (result.count === 0) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'Node not found in project',
      });
    }
    const updated = await this.prisma.pageNode.findFirst({
      where: { id: nodeId, spaceId: spaceId },
      include: NODE_HYDRATION_INCLUDE,
    });
    return mapHydratedRowToPageNodeEntity(updated!, {
      sizeBytes,
      hash,
    });
  }

  public async countNodes(
    spaceId: string,
    pageId?: string | null,
  ): Promise<number> {
    const trimmedPageId = pageId?.trim() || undefined;
    if (trimmedPageId) {
      return await this.prisma.pageNode.count({
        where: { spaceId: spaceId, pageId: trimmedPageId },
      });
    }
    return await this.prisma.pageNode.count({
      where: { spaceId: spaceId },
    });
  }

  public async docExistsInProject(
    spaceId: string,
    docId: string,
    pageId?: string | null,
  ): Promise<boolean> {
    const trimmedPageId = pageId?.trim() || undefined;
    const doc = await this.prisma.pageDoc.findFirst({
      where: {
        id: docId,
        spaceId: spaceId,
        deletedAt: null,
        ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
      },
      select: { id: true },
    });
    return Boolean(doc);
  }

  public async fileExistsInProject(
    spaceId: string,
    fileId: string,
    pageId?: string | null,
  ): Promise<boolean> {
    const trimmedPageId = pageId?.trim() || undefined;
    const file = await this.prisma.pageFile.findFirst({
      where: {
        id: fileId,
        spaceId: spaceId,
        deletedAt: null,
        ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
      },
      select: { id: true },
    });
    return Boolean(file);
  }
}
