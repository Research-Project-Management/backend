import { FilestoreService } from '@/modules/pages/filestore';
import {
  StructureService,
  type PageNodeEntity,
} from '@/modules/pages/structure';
import type { PlannedHydrationTask } from '../domain/hydration-planner.domain';
import type { SagaRunner } from '@/modules/pages/core';

export interface FileHydrationSession {
  projectId: string;
  pageId?: string;
  prefetched: boolean;
  nodesByPath: Map<string, PageNodeEntity> | null;
  totalFiles: number;
  saga: SagaRunner;
}

interface FileHydrationContext {
  session: FileHydrationSession;
  task: PlannedHydrationTask;
  existingNode: PageNodeEntity | null;
  structureService: StructureService;
  filestoreService: FilestoreService;
  resolveExistingNodeByPath: (
    session: FileHydrationSession,
    normalizedPath: string,
  ) => Promise<PageNodeEntity | null>;
  removeConflictingNode: (
    session: FileHydrationSession,
    existingNode: PageNodeEntity,
    normalizedPath: string,
  ) => Promise<void>;
  createScopedNode: (
    session: FileHydrationSession,
    dto: {
      path: string;
      name: string;
      type: 'DOC' | 'FILE';
      fileId?: string;
    },
  ) => Promise<PageNodeEntity>;
}

export async function hydrateFileEntry(
  context: FileHydrationContext,
): Promise<void> {
  const {
    session,
    task,
    existingNode,
    structureService,
    filestoreService,
    resolveExistingNodeByPath,
    removeConflictingNode,
    createScopedNode,
  } = context;
  const uploadName = task.cleanRelPath || task.baseName;
  const uploadOpts = session.pageId
    ? { pageId: session.pageId, syncStructureNode: false }
    : { syncStructureNode: false };

  if (existingNode && existingNode.type === 'FILE') {
    const prevId = existingNode.fileId;
    const file = await filestoreService.uploadFileFromBuffer(
      session.projectId,
      uploadName,
      task.entry.data,
      task.mimeType,
      uploadOpts,
    );
    const hash = file.hash?.getValue() ?? String(file.hash);
    try {
      await structureService.updateNodeFileId(
        session.projectId,
        existingNode.id,
        file.id,
        task.entry.data.length,
        hash,
      );
    } catch (firstError) {
      const recheck = await resolveExistingNodeByPath(
        session,
        task.normalizedPath,
      );
      if (!recheck) throw firstError;
      await structureService.updateNodeFileId(
        session.projectId,
        recheck.id,
        file.id,
        task.entry.data.length,
        hash,
      );
    }
    if (prevId && prevId !== file.id)
      await filestoreService.deleteFile?.(
        session.projectId,
        prevId,
        true,
        session.pageId,
      );
    session.totalFiles += 1;
    return;
  }

  if (existingNode)
    await removeConflictingNode(session, existingNode, task.normalizedPath);
  const previousFile =
    typeof filestoreService.findByProjectAndName === 'function'
      ? await filestoreService.findByProjectAndName(
          session.projectId,
          uploadName,
          session.pageId,
        )
      : null;
  const file = await filestoreService.uploadFileFromBuffer(
    session.projectId,
    uploadName,
    task.entry.data,
    task.mimeType,
    uploadOpts,
  );
  if (!previousFile || previousFile.id !== file.id) {
    await session.saga.step(
      `file ${task.normalizedPath}`,
      async () => file,
      (created) =>
        filestoreService.deleteFile?.(
          session.projectId,
          created.id,
          true,
          session.pageId,
        ),
    );
  }
  const alreadyCreated = session.prefetched
    ? null
    : await resolveExistingNodeByPath(session, task.normalizedPath);

  if (!alreadyCreated) {
    const created = await session.saga.step(
      `file node ${task.normalizedPath}`,
      () =>
        createScopedNode(session, {
          path: task.normalizedPath,
          name: task.baseName,
          type: 'FILE',
          fileId: file.id,
        }),
      async (node) => {
        await structureService.deleteNode(session.projectId, node.id);
      },
    );
    if (session.nodesByPath)
      session.nodesByPath.set(task.normalizedPath, created);
  } else if (session.nodesByPath) {
    session.nodesByPath.set(task.normalizedPath, alreadyCreated);
  }
  session.totalFiles += 1;
}
