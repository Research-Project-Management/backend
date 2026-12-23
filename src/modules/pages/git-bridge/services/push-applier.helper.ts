/**
 * git-bridge/services/push-applier.helper.ts
 * O(F) RAM-indexed Push Applier + GoF Memento (`EntryMemento`) + Saga Compensation.
 */

import { Logger } from '@nestjs/common';
import { isTextPath, SagaRunner } from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { FilestoreService } from '@/modules/pages/filestore';
import { SnapshotService } from '@/modules/pages/history';
import { StructureService } from '@/modules/pages/structure';
import { PackAdapter } from '../adapters/pack.adapter';
import { RepoAdapter } from '../adapters/repo.adapter';
import { splitLines } from '../domain/pack.domain';
import { GC_THRESHOLD, RepoPathVo } from '../domain/policy';
import { GitBridgeRepository } from '../git-bridge.repository';

export interface PushSummary {
  readonly created: string[];
  readonly updated: string[];
  readonly deleted: string[];
}

export interface DocSnapshot {
  readonly lines: string[];
  readonly version: number;
  readonly deleted: boolean;
}

export interface IndexedTreeNode {
  readonly id: string;
  readonly path: string;
  readonly type: 'DOC' | 'FILE' | 'FOLDER';
  readonly parentId?: string | null;
  readonly docId?: string | null;
  readonly fileId?: string | null;
  readonly isRootDoc?: boolean;
}

export interface UpsertCtx {
  readonly spaceId: string;
  readonly pageId?: string;
  readonly path: RepoPathVo;
  readonly parentId: string | null;
  readonly content: Buffer;
  readonly nodesByPath?: Map<string, IndexedTreeNode>;
}

export interface PushApplierContext {
  readonly logger: Logger;
  readonly repo: GitBridgeRepository;
  readonly gitRepo: RepoAdapter;
  readonly pack: PackAdapter;
  readonly docstore: DocstoreService;
  readonly filestore: FilestoreService;
  readonly structure: StructureService;
  readonly snapshots?: SnapshotService;
  readonly createStrategies: Record<
    'doc' | 'file',
    (ctx: UpsertCtx) => Promise<void>
  >;
  readonly flushLiveDocs: (
    spaceId: string,
    nodes: ReadonlyArray<{ docId?: string | null }>,
  ) => Promise<string[]>;
  readonly prefetchDocs: (
    spaceId: string,
    pageId?: string,
  ) => Promise<Map<string, DocSnapshot>>;
  readonly publishDocChange: (
    spaceId: string,
    docId: string,
    lines: string[],
    version: number,
  ) => Promise<void>;
}

export class EntryMemento {
  private constructor(
    public readonly path: RepoPathVo,
    public readonly existed: boolean,
    public readonly nodeId?: string,
    public readonly type?: 'DOC' | 'FILE' | 'FOLDER',
    public readonly parentId?: string | null,
    public readonly docId?: string | null,
    public readonly fileId?: string | null,
    public readonly isRoot?: boolean,
    public readonly lines?: string[],
    public readonly version?: number,
  ) {}

  public static empty(path: RepoPathVo): EntryMemento {
    return new EntryMemento(path, false);
  }

  public static capture(
    path: RepoPathVo,
    node: IndexedTreeNode,
    doc?: { lines?: string[]; version?: number } | null,
  ): EntryMemento {
    return new EntryMemento(
      path,
      true,
      node.id,
      node.type,
      node.parentId ?? null,
      node.docId ?? null,
      node.fileId ?? null,
      node.isRootDoc,
      doc?.lines ? [...doc.lines] : undefined,
      doc?.version,
    );
  }
}

async function ensureDir(
  structure: StructureService,
  spaceId: string,
  pageId: string | undefined,
  dir: string,
  dirIds: Map<string, string | null>,
): Promise<string | null> {
  if (dir === '/') return null;
  if (dirIds.has(dir)) return dirIds.get(dir) ?? null;
  const folder = await structure.mkdirp(spaceId, dir, pageId);
  const id = folder?.id ?? null;
  dirIds.set(dir, id);
  return id;
}

async function deleteEntry(
  ctx: PushApplierContext,
  spaceId: string,
  path: RepoPathVo,
  nodesByPath: Map<string, IndexedTreeNode>,
): Promise<boolean> {
  const node = nodesByPath.get(path.project);
  if (!node) return false;
  try {
    await ctx.structure.deleteNode(spaceId, node.id);
  } catch (err: unknown) {
    const status =
      (err as { status?: number; statusCode?: number })?.status ??
      (err as { status?: number; statusCode?: number })?.statusCode;
    if (
      status !== 404 &&
      !(err instanceof Error && err.name === 'NodeNotFoundError')
    ) {
      throw err;
    }
  }
  nodesByPath.delete(path.project);
  return true;
}

async function upsertEntry(
  ctx: PushApplierContext,
  spaceId: string,
  pageId: string | undefined,
  path: RepoPathVo,
  content: Buffer,
  dirIds: Map<string, string | null>,
  nodesByPath: Map<string, IndexedTreeNode>,
): Promise<'created' | 'updated'> {
  const isText = isTextPath(path.project, content);
  const existing = nodesByPath.get(path.project) ?? null;

  if (existing?.docId && isText) {
    const lines = splitLines(content.toString('utf8'));
    const update = await ctx.docstore.updateDoc(spaceId, existing.docId, {
      lines,
    });
    await ctx.publishDocChange(
      spaceId,
      existing.docId,
      lines,
      update.doc.version,
    );
    return 'updated';
  }

  let kind: 'created' | 'updated' = 'created';
  if (existing) {
    await deleteEntry(ctx, spaceId, path, nodesByPath);
    kind = 'updated';
  }

  const parentId = await ensureDir(
    ctx.structure,
    spaceId,
    pageId,
    path.dir,
    dirIds,
  );
  await ctx.createStrategies[isText ? 'doc' : 'file']({
    spaceId,
    pageId,
    path,
    parentId,
    content,
    nodesByPath,
  });
  return kind;
}

async function restoreMemento(
  ctx: PushApplierContext,
  spaceId: string,
  pageId: string | undefined,
  snap: EntryMemento,
  nodesByPath: Map<string, IndexedTreeNode>,
): Promise<void> {
  let cur: IndexedTreeNode | null =
    nodesByPath.get(snap.path.project) ??
    (typeof ctx.structure.getNodeByPath === 'function'
      ? await ctx.structure
          .getNodeByPath(spaceId, snap.path.project, pageId)
          .catch(() => null)
      : null);

  if (!snap.existed) {
    if (cur) {
      nodesByPath.set(snap.path.project, cur);
      await deleteEntry(ctx, spaceId, snap.path, nodesByPath).catch(
        () => false,
      );
    }
    return;
  }

  if (
    cur &&
    (cur.id !== snap.nodeId ||
      (cur.docId ?? null) !== (snap.docId ?? null) ||
      (cur.fileId ?? null) !== (snap.fileId ?? null))
  ) {
    nodesByPath.set(snap.path.project, cur);
    await deleteEntry(ctx, spaceId, snap.path, nodesByPath).catch(() => false);
    cur = null;
  }

  if (snap.fileId)
    await ctx.filestore.restoreFile(spaceId, snap.fileId).catch(() => false);

  if (snap.docId) {
    await ctx.docstore
      .patchDoc(spaceId, snap.docId, { deleted: false })
      .catch(() => undefined);
    if (snap.lines) {
      const update = await ctx.docstore.updateDoc(spaceId, snap.docId, {
        lines: snap.lines,
      });
      await ctx.publishDocChange(
        spaceId,
        snap.docId,
        snap.lines,
        update.doc.version,
      );
    } else if (typeof ctx.docstore.getDoc === 'function') {
      const restored = await ctx.docstore
        .getDoc(spaceId, snap.docId)
        .catch(() => null);
      if (restored && Array.isArray(restored.lines)) {
        await ctx.publishDocChange(
          spaceId,
          snap.docId,
          restored.lines,
          restored.version ?? snap.version ?? 1,
        );
      }
    }
  }

  if (!cur && snap.type && snap.type !== 'FOLDER') {
    const recreated = await ctx.structure
      .createNode(
        spaceId,
        {
          name: snap.path.name,
          path: snap.path.project,
          parentId: snap.parentId ?? null,
          type: snap.type,
          docId: snap.docId ?? undefined,
          fileId: snap.fileId ?? undefined,
          isRootDoc: snap.isRoot,
          pageId,
        },
        pageId,
      )
      .catch(() => null);

    if (recreated) {
      nodesByPath.set(snap.path.project, recreated);
      if (snap.isRoot)
        await ctx.structure
          .setRootDoc(spaceId, recreated.id)
          .catch(() => undefined);
    }
  }
}

export async function executeApplyPushHelper(
  ctx: PushApplierContext,
  repoId: string,
  oldSha: string | null,
  newSha: string,
  userId?: string,
): Promise<PushSummary> {
  const diff = await ctx.gitRepo.diffCommits(repoId, oldSha, newSha);
  if (diff.entries.length === 0) {
    ctx.gitRepo.recordPush(repoId, newSha, diff.treeOid);
    return { created: [], updated: [], deleted: [] };
  }

  const { spaceId, pageId } = await ctx.repo.resolveTarget(repoId);
  const nodes = await ctx.structure
    .getAllNodes(spaceId, undefined, pageId)
    .catch(() => []);
  await ctx.flushLiveDocs(spaceId, nodes);
  const docs = await ctx.prefetchDocs(spaceId, pageId);

  const nodesByPath = new Map<string, IndexedTreeNode>();
  const dirIds = new Map<string, string | null>([['/', null]]);
  for (const node of nodes) {
    if (node.path) nodesByPath.set(node.path, node);
    if (node.type === 'FOLDER' && node.path) dirIds.set(node.path, node.id);
  }

  const mementos = new Map<string, EntryMemento>();
  for (const e of diff.entries) {
    if (mementos.has(e.path.project)) continue;
    const node = nodesByPath.get(e.path.project);
    const doc = node?.docId ? (docs.get(node.docId) ?? null) : null;
    mementos.set(
      e.path.project,
      node
        ? EntryMemento.capture(e.path, node, doc)
        : EntryMemento.empty(e.path),
    );
  }

  const summary: PushSummary = { created: [], updated: [], deleted: [] };
  const saga = new SagaRunner({
    logger: ctx.logger,
    contextName: `SyncService.applyPush(${repoId})`,
  });

  try {
    for (const item of diff.entries) {
      const snap = mementos.get(item.path.project)!;
      await saga.step(
        `${item.status}:${item.path.project}`,
        async () => {
          if (item.status === 'D') {
            if (await deleteEntry(ctx, spaceId, item.path, nodesByPath)) {
              summary.deleted.push(item.path.project);
            }
            return;
          }
          const kind = await upsertEntry(
            ctx,
            spaceId,
            pageId,
            item.path,
            item.content!,
            dirIds,
            nodesByPath,
          );
          summary[kind].push(item.path.project);
        },
        async () => {
          await restoreMemento(ctx, spaceId, pageId, snap, nodesByPath);
        },
      );
    }
  } catch (err) {
    await saga.compensateAll();
    throw err;
  }

  ctx.gitRepo.recordPush(repoId, newSha, diff.treeOid);
  let snapshotId: string | null = null;
  if (ctx.snapshots) {
    const short = newSha.slice(0, 7);
    const title = diff.message.split('\n')[0]?.trim();
    const summaryText = title
      ? `Git push (${short}): ${title}`.slice(0, 500)
      : `Pushed via Git (${short})`;
    const created = await ctx.snapshots
      .createSnapshot(
        spaceId,
        { summary: summaryText, isAutomatic: false, pageId },
        userId ?? null,
        pageId,
      )
      .catch(() => null);
    snapshotId = created?.id ?? null;
  }

  if (pageId) {
    const subject = diff.message.split('\n')[0]?.trim().slice(0, 255) || null;
    const gcCount = await ctx.repo
      .recordPushTransition({
        pageId,
        pusherId: userId ?? null,
        snapshotId,
        beforeOid: oldSha,
        afterOid: newSha,
        rootTreeOid: diff.treeOid,
        commitSubject: subject,
        addedCount: summary.created.length,
        modifiedCount: summary.updated.length,
        deletedCount: summary.deleted.length,
        totalBytes: diff.totalBytes,
      })
      .catch(() => 0);
    if (gcCount >= GC_THRESHOLD) {
      void ctx.pack.runGc(repoId).then(() => ctx.repo.resetGcPushCount(pageId));
    }
  }

  return summary;
}
