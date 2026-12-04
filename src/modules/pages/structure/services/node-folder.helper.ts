/**
 * modules/pages/structure/services/node-folder.helper.ts
 * Shared mutation context and parent-folder resolution/materialization helpers.
 */

import type { Logger } from '@nestjs/common';
import { NodePathVo, PageDomainEventBus } from '@/modules/pages/core';
import type { DocstoreService } from '@/modules/pages/docstore';
import type { RealtimeFacade } from '@/modules/realtime/realtime.facade';
import { PageNodeEntity } from '../domain/node.entity';
import {
  DuplicateNodePathError,
  InvalidNodeNameError,
  NodeNotFoundError,
  StructureError,
} from '../domain/structure.errors';
import type { StructureRepository } from '../repositories/structure.repository';

export interface NodeMutationContext {
  readonly repository: StructureRepository;
  readonly logger: Logger;
  readonly domainEventBus: PageDomainEventBus;
  readonly realtimeService?: RealtimeFacade;
  readonly docstoreService?: DocstoreService;
}

export async function mkdirpInternalHelper(
  repository: StructureRepository,
  projectId: string,
  dirPath: string,
  pageId?: string,
): Promise<PageNodeEntity> {
  const parsed = NodePathVo.parse(dirPath);
  if (parsed.normalizedPath === '/') {
    throw new StructureError('Cannot mkdirp root directory');
  }

  const segmentEntries: Array<{ segment: string; path: string }> = [];
  let runningPath = '';
  for (const segment of parsed.segments) {
    runningPath = NodePathVo.join(runningPath, segment);
    segmentEntries.push({ segment, path: runningPath });
  }

  const existingNodes = await Promise.all(
    segmentEntries.map((entry) =>
      repository.findByPath(projectId, entry.path, pageId),
    ),
  );

  let parentNode: PageNodeEntity | null = null;

  for (let i = 0; i < segmentEntries.length; i++) {
    const { segment, path: currentPath } = segmentEntries[i];
    let found = existingNodes[i];

    if (found && !found.isFolder()) {
      throw new DuplicateNodePathError(currentPath);
    }

    if (!found) {
      try {
        found = await repository.createNode({
          projectId,
          ...(pageId && pageId !== projectId ? { pageId } : {}),
          parentId: parentNode ? parentNode.id : null,
          type: 'FOLDER',
          name: segment,
          path: currentPath,
        });
      } catch (err: unknown) {
        const errObj = err as { code?: string; message?: string } | null;
        if (
          errObj?.code === 'P2002' ||
          errObj?.message?.includes('P2002') ||
          err instanceof DuplicateNodePathError
        ) {
          found = await repository.findByPath(projectId, currentPath, pageId);
          if (!found || !found.isFolder()) {
            throw new DuplicateNodePathError(currentPath);
          }
        } else {
          throw err;
        }
      }
    }

    parentNode = found;
  }

  return parentNode!;
}

export async function resolveOrMaterializeParentFolder(
  repository: StructureRepository,
  projectId: string,
  options: {
    parentId?: string | null;
    explicitPath?: string;
    leafName: string;
    parentRoleLabel?: string;
    pageId?: string;
  },
): Promise<{
  parentNode: PageNodeEntity | null;
  computedPath: string;
}> {
  const roleLabel = options.parentRoleLabel || 'Parent node';
  if (options.parentId) {
    const parentNode = await repository.findById(projectId, options.parentId);
    if (!parentNode) {
      throw new NodeNotFoundError(options.parentId);
    }
    if (
      options.pageId &&
      parentNode.pageId &&
      parentNode.pageId !== options.pageId
    ) {
      throw new InvalidNodeNameError(
        options.parentId,
        'Parent folder belongs to a different page',
      );
    }
    parentNode.assertCanContainChildren(roleLabel);
    return {
      parentNode,
      computedPath: NodePathVo.join(parentNode.path, options.leafName),
    };
  }

  if (options.explicitPath) {
    const parsed = NodePathVo.parse(options.explicitPath);
    if (parsed.parentPath === '/') {
      return { parentNode: null, computedPath: parsed.normalizedPath };
    }
    const existingParent = await repository.findByPath(
      projectId,
      parsed.parentPath,
      options.pageId,
    );
    if (existingParent) {
      existingParent.assertCanContainChildren(roleLabel);
      return {
        parentNode: existingParent,
        computedPath: parsed.normalizedPath,
      };
    }
    const createdParent = await mkdirpInternalHelper(
      repository,
      projectId,
      parsed.parentPath,
      options.pageId,
    );
    return {
      parentNode: createdParent,
      computedPath: parsed.normalizedPath,
    };
  }

  return {
    parentNode: null,
    computedPath: NodePathVo.join('/', options.leafName),
  };
}
