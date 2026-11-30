/**
 * modules/pages/structure/services/node-topology-mutation.ts
 * Move, rename, and subtree delete operations with enriched realtime topology payloads.
 */

import { NodePathVo } from '@/modules/pages/core';
import { PageNodeEntity } from '../domain/node.entity';
import {
  DuplicateNodePathError,
  NodeNotFoundError,
} from '../domain/structure.errors';
import { MoveNodeDto, RenameNodeDto } from '../dto/node.dto';
import {
  type NodeMutationContext,
  resolveOrMaterializeParentFolder,
} from './node-folder.helper';

function buildTopologyBroadcastNode(
  node: PageNodeEntity,
  oldPath: string,
): Record<string, unknown> {
  return {
    ...node.toJSON(),
    oldPath,
    isFolder: node.isFolder(),
  };
}

export async function moveNodeHelper(
  ctx: NodeMutationContext,
  projectId: string,
  nodeId: string,
  dto: MoveNodeDto,
): Promise<PageNodeEntity> {
  const targetNode = await ctx.repository.findById(projectId, nodeId);
  if (!targetNode) {
    throw new NodeNotFoundError(nodeId);
  }
  targetNode.assertMutableTarget();

  const nodePageId = targetNode.pageId || undefined;

  const targetParentId =
    dto.destParentId !== undefined ? dto.destParentId : dto.parentId;
  if (!targetParentId && dto.destPath) {
    const parsedCandidate = NodePathVo.parse(dto.destPath);
    targetNode.validateMoveTo(parsedCandidate.normalizedPath);
    const preConflict = await ctx.repository.findByPath(
      projectId,
      parsedCandidate.normalizedPath,
      nodePageId,
    );
    if (preConflict && preConflict.id !== targetNode.id) {
      throw new DuplicateNodePathError(parsedCandidate.normalizedPath);
    }
  }
  const { parentNode: destParent, computedPath: destPath } =
    await resolveOrMaterializeParentFolder(ctx.repository, projectId, {
      parentId: targetParentId,
      explicitPath: targetParentId ? undefined : dto.destPath,
      leafName: targetNode.name,
      parentRoleLabel: 'Destination parent',
      pageId: nodePageId,
    });
  const newParentId = destParent ? destParent.id : null;

  targetNode.validateMoveTo(destPath);

  const existing = await ctx.repository.findByPath(
    projectId,
    destPath,
    nodePageId,
  );
  if (existing && existing.id !== targetNode.id) {
    throw new DuplicateNodePathError(destPath);
  }

  const oldPath = targetNode.path;
  await ctx.repository.moveSubtree(projectId, oldPath, destPath, newParentId, {
    nodeId: targetNode.id,
    pageId: nodePageId ?? null,
  });

  const node = (await ctx.repository.findById(projectId, targetNode.id))!;

  ctx.realtimeService?.broadcastFileTreeChange(projectId, {
    action: 'move',
    node: buildTopologyBroadcastNode(node, oldPath),
  });
  return node;
}

export async function renameNodeHelper(
  ctx: NodeMutationContext,
  projectId: string,
  nodeId: string,
  dto: RenameNodeDto,
): Promise<PageNodeEntity> {
  const existingNode = await ctx.repository.findById(projectId, nodeId);
  if (!existingNode) {
    throw new NodeNotFoundError(nodeId);
  }
  existingNode.assertMutableTarget();

  const previousPath = existingNode.path;
  const nodePageId = existingNode.pageId || undefined;

  // If caller passes a relative or absolute path (e.g. "sections/new_name.tex" or "/new_name.tex"),
  // extract the leaf name when the parent folder is unchanged, or delegate to move+rename when the parent folder changes.
  const rawInput = (dto.name || '').trim();
  if (rawInput.includes('/') || rawInput.includes('\\')) {
    const parsed = NodePathVo.parse(rawInput);
    const currentParentPath = NodePathVo.dirname(existingNode.path);
    if (parsed.parentPath !== currentParentPath) {
      existingNode.validateMoveTo(parsed.normalizedPath);
      const preConflict = await ctx.repository.findByPath(
        projectId,
        parsed.normalizedPath,
        nodePageId,
      );
      if (preConflict && preConflict.id !== existingNode.id) {
        throw new DuplicateNodePathError(parsed.normalizedPath);
      }
      const { parentNode: destParent, computedPath: destPath } =
        await resolveOrMaterializeParentFolder(ctx.repository, projectId, {
          explicitPath: parsed.normalizedPath,
          leafName: parsed.leafName,
          parentRoleLabel: 'Destination parent',
          pageId: nodePageId,
        });
      existingNode.validateMoveTo(destPath);
      const conflict = await ctx.repository.findByPath(
        projectId,
        destPath,
        nodePageId,
      );
      if (conflict && conflict.id !== existingNode.id) {
        throw new DuplicateNodePathError(destPath);
      }
      await ctx.repository.moveSubtree(
        projectId,
        existingNode.path,
        destPath,
        destParent ? destParent.id : null,
        { nodeId: existingNode.id, pageId: nodePageId ?? null },
      );
      const movedAndRenamed = (await ctx.repository.findById(
        projectId,
        existingNode.id,
      ))!;
      ctx.realtimeService?.broadcastFileTreeChange(projectId, {
        action: 'rename',
        node: buildTopologyBroadcastNode(movedAndRenamed, previousPath),
      });
      return movedAndRenamed;
    }
    dto = { ...dto, name: parsed.leafName };
  }

  const newName = dto.name;
  NodePathVo.validateFilename(newName);

  let node: PageNodeEntity;
  if (existingNode.name === newName) {
    node = existingNode;
  } else {
    const { oldPath, newPath } = existingNode.renameTo(newName);

    const conflict = await ctx.repository.findByPath(
      projectId,
      newPath,
      nodePageId,
    );
    if (conflict && conflict.id !== existingNode.id) {
      throw new DuplicateNodePathError(newPath);
    }

    if (existingNode.isFolder()) {
      await ctx.repository.moveSubtree(
        projectId,
        oldPath,
        newPath,
        existingNode.parentId,
        { nodeId: existingNode.id, pageId: nodePageId ?? null },
      );
      node = (await ctx.repository.findById(projectId, existingNode.id))!;
    } else {
      node = await ctx.repository.renameNode(
        projectId,
        existingNode.id,
        newName,
        newPath,
      );
    }
  }

  ctx.realtimeService?.broadcastFileTreeChange(projectId, {
    action: 'rename',
    node: buildTopologyBroadcastNode(node, previousPath),
  });
  return node;
}

export async function deleteNodeHelper(
  ctx: NodeMutationContext,
  projectId: string,
  nodeId: string,
  autoDetectRootDocFn: (
    projectId: string,
    docContents: Map<string, string[]>,
    existingNodes?: PageNodeEntity[],
    pageId?: string | null,
  ) => Promise<PageNodeEntity | null>,
): Promise<PageNodeEntity[]> {
  const node = await ctx.repository.findById(projectId, nodeId);
  if (!node) {
    throw new NodeNotFoundError(nodeId);
  }
  node.assertMutableTarget();

  const nodePageId = node.pageId || undefined;

  const deletedNodes = await ctx.repository.deleteSubtree(
    projectId,
    node.path,
    nodePageId ?? null,
  );

  const docIds = Array.from(
    new Set(
      deletedNodes
        .map((n) => n.docId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
  const fileIds = Array.from(
    new Set(
      deletedNodes
        .map((n) => n.fileId)
        .filter((id): id is string => typeof id === 'string' && id.length > 0),
    ),
  );
  const hadRootDoc = deletedNodes.some((n) => n.isRootDoc);

  // NOTE: Soft-deleting nodes/subtrees preserves FileBlob ref-counts and SpaceQuota
  // while files remain restorable in Trash; reclamation happens strictly on permanent purge.

  await ctx.domainEventBus.publish({
    type: 'manuscript.nodes.deleted',
    projectId,
    deletedDocIds: docIds,
    deletedFileIds: fileIds,
    hadRootDoc,
    occurredAt: Date.now(),
  });

  if (hadRootDoc) {
    await ctx.repository.unsetRootDoc(projectId, nodePageId ?? null);
    const docContentsMap = new Map<string, string[]>();
    if (ctx.docstoreService) {
      let allDocs: Array<{ id?: string; _id?: string; lines?: string[] }> = [];
      try {
        allDocs = await ctx.docstoreService.getAllDocs(projectId, nodePageId);
      } catch (_docReadErr) {
        // non-blocking fallback to filename-based root detection
      }
      for (const d of allDocs) {
        const dId = d.id || d._id;
        if (dId && Array.isArray(d.lines)) {
          docContentsMap.set(dId, d.lines);
        }
      }
    }
    await autoDetectRootDocFn(
      projectId,
      docContentsMap,
      undefined,
      nodePageId ?? null,
    ).catch(() => null);
  }

  ctx.realtimeService?.broadcastFileTreeChange(projectId, {
    action: 'delete',
    node: {
      id: nodeId,
      docId: node.docId ?? null,
      fileId: node.fileId ?? null,
      path: node.path,
      oldPath: node.path,
      type: node.type,
      isFolder: node.isFolder(),
      deletedDocIds: docIds,
      deletedFileIds: fileIds,
    },
  });
  return deletedNodes;
}
