/**
 * modules/pages/structure/services/node-mutation.ts
 * Virtual tree node creation and folder materialization helpers.
 */

import { NotFoundException } from '@nestjs/common';
import { NodePathVo } from '@/modules/pages/core';
import { PageNodeEntity } from '../domain/node.entity';
import { DuplicateNodePathError } from '../domain/structure.errors';
import { FileTreeBuilder } from '../domain/tree-builder';
import { CreateNodeDto } from '../dto/node.dto';
import {
  mkdirpInternalHelper,
  type NodeMutationContext,
  resolveOrMaterializeParentFolder,
} from './node-folder.helper';

export {
  mkdirpInternalHelper,
  type NodeMutationContext,
  resolveOrMaterializeParentFolder,
};
export {
  deleteNodeHelper,
  moveNodeHelper,
  renameNodeHelper,
} from './node-topology-mutation';

export async function createNodeHelper(
  ctx: NodeMutationContext,
  projectId: string,
  dto: CreateNodeDto,
  pageId?: string,
): Promise<PageNodeEntity> {
  const rawTarget = dto.path && dto.path.trim() !== '' ? dto.path : dto.name;
  const parsedTarget = NodePathVo.parse(rawTarget);
  const leafName = parsedTarget.leafName || NodePathVo.parse(dto.name).leafName;
  NodePathVo.validateFilename(leafName);

  const candidatePageId = (pageId || dto.pageId || '').trim() || undefined;
  const resolvedInputPageId = candidatePageId;

  const currentCount = await ctx.repository.countNodes(
    projectId,
    resolvedInputPageId,
  );
  FileTreeBuilder.validateProjectFileLimit(currentCount);

  const explicitPath =
    dto.path && dto.path.trim() !== ''
      ? dto.path
      : !dto.parentId && parsedTarget.folderSegments.length > 0
        ? parsedTarget.normalizedPath
        : undefined;

  const { parentNode, computedPath } = await resolveOrMaterializeParentFolder(
    ctx.repository,
    projectId,
    {
      parentId: dto.parentId,
      explicitPath,
      leafName,
      parentRoleLabel: 'Parent node',
      pageId: resolvedInputPageId,
    },
  );

  const parentScopedPageId = parentNode?.pageId || undefined;
  const effectivePageId = resolvedInputPageId || parentScopedPageId;

  const existing = await ctx.repository.findByPath(
    projectId,
    computedPath,
    effectivePageId,
  );
  if (existing) {
    if (dto.type === 'FILE' && dto.fileId && existing.fileId === dto.fileId) {
      ctx.realtimeService?.broadcastFileTreeChange(projectId, {
        action: 'create',
        node: existing,
      });
      return existing;
    }
    throw new DuplicateNodePathError(computedPath);
  }

  if (dto.type === 'FILE' && dto.fileId && ctx.repository.findByFileId) {
    const preSyncedNode = await ctx.repository.findByFileId(
      projectId,
      dto.fileId,
      effectivePageId,
    );
    if (preSyncedNode) {
      await ctx.repository.moveSubtree(
        projectId,
        preSyncedNode.path,
        computedPath,
        parentNode ? parentNode.id : null,
        { nodeId: preSyncedNode.id, pageId: effectivePageId },
      );
      const movedNode =
        (await ctx.repository.findById(projectId, preSyncedNode.id)) ??
        preSyncedNode;
      ctx.realtimeService?.broadcastFileTreeChange(projectId, {
        action: 'create',
        node: movedNode,
      });
      return movedNode;
    }
  }

  let resolvedDocId = dto.docId;
  let resolvedSizeBytes: number | undefined;
  let resolvedHash: string | null | undefined;

  if (resolvedDocId && ctx.repository.docExistsInProject) {
    const exists = await ctx.repository.docExistsInProject(
      projectId,
      resolvedDocId,
      effectivePageId,
    );
    if (!exists) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'Document not found in page',
      });
    }
  } else if (dto.type === 'DOC' && !resolvedDocId && ctx.docstoreService) {
    const initialLines =
      dto.content && dto.content.length > 0 ? dto.content.split(/\r?\n/) : [''];
    const createdDoc = await ctx.docstoreService.createDoc(projectId, {
      ...(effectivePageId ? { pageId: effectivePageId } : {}),
      path: NodePathVo.toRelative(computedPath),
      lines: initialLines,
    });
    resolvedDocId = createdDoc.id;
    resolvedSizeBytes = createdDoc.sizeBytes;
    resolvedHash = createdDoc.hash;
  }

  if (dto.fileId && ctx.repository.fileExistsInProject) {
    const exists = await ctx.repository.fileExistsInProject(
      projectId,
      dto.fileId,
      effectivePageId,
    );
    if (!exists) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: 'File asset not found in page',
      });
    }
  }

  try {
    let shouldSetRootDoc = Boolean(dto.isRootDoc && dto.type === 'DOC');
    if (
      !shouldSetRootDoc &&
      dto.type === 'DOC' &&
      /\.(tex|rtex|rnw)$/i.test(leafName)
    ) {
      const existingRoot = await ctx.repository
        .getRootDoc(projectId, effectivePageId)
        .catch(() => null);
      if (!existingRoot) {
        shouldSetRootDoc = true;
      }
    }
    const node = await ctx.repository.createNode({
      projectId,
      ...(effectivePageId ? { pageId: effectivePageId } : {}),
      parentId: parentNode ? parentNode.id : null,
      type: dto.type,
      name: leafName,
      path: computedPath,
      docId: resolvedDocId,
      fileId: dto.fileId,
      isRootDoc: shouldSetRootDoc,
      ...(resolvedSizeBytes !== undefined
        ? { sizeBytes: resolvedSizeBytes }
        : {}),
      ...(resolvedHash !== undefined ? { hash: resolvedHash } : {}),
    });

    if (shouldSetRootDoc) {
      try {
        await ctx.repository.setRootDoc(projectId, node.id);
        node.markAsRootDoc(true);
      } catch (rootErr: unknown) {
        ctx.logger.warn(
          `Failed to set root doc for newly created node ${node.id} in project ${projectId}: ${String(rootErr)}`,
        );
      }
    }

    ctx.realtimeService?.broadcastFileTreeChange(projectId, {
      action: 'create',
      node,
    });
    return node;
  } catch (err: unknown) {
    if (resolvedDocId && !dto.docId) {
      try {
        if (ctx.docstoreService) {
          if (typeof ctx.docstoreService.deleteDoc === 'function') {
            await ctx.docstoreService.deleteDoc(projectId, resolvedDocId, {
              soft: false,
            });
          } else {
            await ctx.docstoreService.patchDoc(projectId, resolvedDocId, {
              deleted: true,
              deletedAt: new Date().toISOString(),
            });
          }
        }
      } catch (rollbackErr) {
        ctx.logger.warn(
          `Failed to delete orphan backing doc ${resolvedDocId} after createNode error: ${String(rollbackErr)}`,
        );
      }
    }
    const errObj = err as { code?: string; message?: string } | null;
    if (errObj?.code === 'P2002' || errObj?.message?.includes('P2002')) {
      throw new DuplicateNodePathError(computedPath);
    }
    throw err;
  }
}
