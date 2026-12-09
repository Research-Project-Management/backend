/**
 * git-bridge/services/sync.service.ts
 * GoF Facade + Lock Decorator (`withLock`) + Virtual Proxy (`materializedCache`)
 * + Data-Driven Strategy (`createStrategies`).
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { LRUCache } from 'lru-cache';
import { DistributedLockService, mapWithConcurrency } from '@/core';
import {
  LIVE_COLLABORATION_PORT,
  LiveCollaborationPort,
  NOOP_LIVE_COLLABORATION,
  PageDomainEventBus,
  UserResolverService,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { FilestoreService } from '@/modules/pages/filestore';
import { SnapshotService } from '@/modules/pages/history';
import { StructureService } from '@/modules/pages/structure';
import { PackAdapter } from '../adapters/pack.adapter';
import { BlobEntry, GitAuthor, RepoAdapter } from '../adapters/repo.adapter';
import { GitBridgeError } from '../domain/errors';
import {
  hasSideband,
  PktReportBuilder,
  splitLines,
} from '../domain/pack.domain';
import {
  DEFAULT_BRANCH,
  GitService,
  MAIN_REF,
  RepoPathVo,
} from '../domain/policy';
import { GitBridgeRepository } from '../git-bridge.repository';
import {
  type DocSnapshot,
  EntryMemento,
  type PushApplierContext,
  type PushSummary,
  type UpsertCtx,
  executeApplyPushHelper,
} from './push-applier.helper';

export { EntryMemento, type PushSummary };

const FILE_CONCURRENCY = 8;
const LOCK_TTL_MS = 120_000;
const HEARTBEAT_MS = 30_000;
const LOCK_WAIT_MS = 15_000;

interface MaterializedNodeOid {
  readonly sig: string;
  readonly oid: string;
}
interface MaterializedRepoState {
  readonly fingerprint: string;
  readonly headOid: string;
  readonly treeOid: string;
  readonly nodeOids: ReadonlyMap<string, MaterializedNodeOid>;
}
export interface FingerprintNode {
  readonly path: string;
  readonly type: string;
  readonly docId?: string | null;
  readonly fileId?: string | null;
  readonly hash?: string | null;
  readonly rev?: number | null;
  readonly sizeBytes?: number | null;
}

function buildNodeSignature(node: FingerprintNode): string | null {
  if (!node.hash && node.rev == null) return null;
  return `${node.type}|${node.docId ?? ''}|${node.fileId ?? ''}|${node.hash ?? ''}|${node.rev ?? ''}|${node.sizeBytes ?? 0}`;
}

export function computeWorkspaceFingerprint(
  nodes: readonly FingerprintNode[],
): string {
  let ordered = nodes;
  for (let i = 1; i < nodes.length; i++) {
    if (nodes[i].path < nodes[i - 1].path) {
      ordered = [...nodes].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      );
      break;
    }
  }
  const hasher = createHash('sha256');
  for (const n of ordered) {
    hasher.update(
      `${n.path}\0${n.type}\0${n.docId ?? ''}\0${n.fileId ?? ''}\0${n.hash ?? ''}\0${n.rev ?? ''}\0${n.sizeBytes ?? 0}\n`,
    );
  }
  return hasher.digest('hex');
}

async function readStream(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of stream)
    chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks);
}

@Injectable()
export class SyncService {
  private readonly logger = new Logger(SyncService.name);
  private readonly queues = new Map<string, Promise<unknown>>();
  private readonly live: LiveCollaborationPort;
  private readonly eventBus: PageDomainEventBus;
  private readonly materializedCache = new LRUCache<
    string,
    MaterializedRepoState
  >({
    max: 256,
    ttl: 60 * 60 * 1000,
  });
  private readonly createStrategies: Record<
    'doc' | 'file',
    (ctx: UpsertCtx) => Promise<void>
  >;

  constructor(
    private readonly repo: GitBridgeRepository,
    private readonly gitRepo: RepoAdapter,
    private readonly pack: PackAdapter,
    private readonly docstore: DocstoreService,
    private readonly filestore: FilestoreService,
    private readonly structure: StructureService,
    @Optional()
    @Inject(LIVE_COLLABORATION_PORT)
    liveCollab?: LiveCollaborationPort,
    @Optional() eventBus?: PageDomainEventBus,
    @Optional() private readonly distLock?: DistributedLockService,
    @Optional() private readonly snapshots?: SnapshotService,
    @Optional() private readonly users?: UserResolverService,
  ) {
    this.live = liveCollab ?? NOOP_LIVE_COLLABORATION;
    this.eventBus = eventBus ?? new PageDomainEventBus(this.live);
    this.createStrategies = {
      doc: async ({
        spaceId,
        pageId,
        path,
        parentId,
        content,
        nodesByPath,
      }) => {
        const lines = splitLines(content.toString('utf8'));
        const doc = await this.docstore.createDoc(spaceId, {
          path: path.project,
          lines,
          pageId,
        });
        const created = await this.structure.createNode(
          spaceId,
          { name: path.name, parentId, type: 'DOC', docId: doc.id, pageId },
          pageId,
        );
        if (created && nodesByPath) nodesByPath.set(path.project, created);
        if (doc.id) {
          await this.publishDocChange(spaceId, doc.id, lines, doc.version ?? 1);
        }
      },
      file: async ({
        spaceId,
        pageId,
        path,
        parentId,
        content,
        nodesByPath,
      }) => {
        const file = await this.filestore.uploadFileFromBuffer(
          spaceId,
          path.repo,
          content,
          undefined,
          { syncStructureNode: false, ...(pageId ? { pageId } : {}) },
        );
        const created = await this.structure.createNode(
          spaceId,
          { name: path.name, parentId, type: 'FILE', fileId: file.id, pageId },
          pageId,
        );
        if (created && nodesByPath) nodesByPath.set(path.project, created);
      },
    };
  }

  public withLock<T>(repoId: string, task: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(repoId) ?? Promise.resolve();
    const next = prev
      .catch(() => undefined)
      .then(() => this.acquireClusterLock(repoId, task));
    const tail = next.catch(() => undefined);
    this.queues.set(repoId, tail);
    void tail.then(() => {
      if (this.queues.get(repoId) === tail) this.queues.delete(repoId);
    });
    return next;
  }

  private async acquireClusterLock<T>(
    repoId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    if (!this.distLock) return task();
    const key = `git-repo:${repoId}`;
    const deadline = Date.now() + LOCK_WAIT_MS;
    let waitMs = 60;

    while (Date.now() < deadline) {
      let executed = false;
      let out!: T;
      await this.distLock.withLock(key, LOCK_TTL_MS, async ({ heartbeat }) => {
        executed = true;
        const timer = setInterval(
          () => void heartbeat().catch(() => false),
          HEARTBEAT_MS,
        );
        timer.unref?.();
        try {
          out = await task();
        } finally {
          clearInterval(timer);
        }
      });
      if (executed) return out;
      await new Promise((r) => setTimeout(r, waitMs));
      waitMs = Math.min(waitMs * 2, 500);
    }

    throw new GitBridgeError(
      'Repository is busy with another Git operation; please retry.',
      'GIT_REPO_BUSY',
      429,
    );
  }

  public advertiseRefs(repoId: string, service: GitService): Promise<Buffer> {
    return this.withLock(repoId, async () => {
      await this.materialize(repoId);
      return this.pack.advertiseRefs(repoId, service);
    });
  }

  public streamUpload(
    repoId: string,
    input: Readable,
    output: Writable,
    onFirstByte: () => void,
  ): Promise<void> {
    return this.withLock(repoId, async () => {
      await this.materialize(repoId);
      await this.pack.streamUpload(repoId, input, output, onFirstByte);
    });
  }

  public receivePush(
    repoId: string,
    userId: string,
    input: Readable,
  ): Promise<{ stdout: Buffer }> {
    return this.withLock(repoId, async () => {
      const oldSha = await this.materialize(repoId);
      const rpc = await this.pack.receivePack(repoId, input);
      const sideband = hasSideband(rpc.stdout);
      const extraRefs = (await this.gitRepo.listRefs(repoId)).filter(
        (r) => r !== MAIN_REF,
      );
      for (const ref of extraRefs) await this.gitRepo.deleteRef(repoId, ref);

      const newSha = await this.gitRepo.resolveRef(repoId);
      if (!newSha) {
        await this.gitRepo.setMainRef(repoId, oldSha);
        return {
          stdout: PktReportBuilder.reject(
            `Deleting branch '${DEFAULT_BRANCH}' is not permitted`,
            { sideband },
          ),
        };
      }
      if (newSha === oldSha) {
        if (extraRefs.length > 0) {
          return {
            stdout: PktReportBuilder.reject(
              `Only the '${DEFAULT_BRANCH}' branch can be pushed`,
              { sideband },
            ),
          };
        }
        return { stdout: rpc.stdout };
      }
      if (oldSha && !(await this.gitRepo.isAncestor(repoId, oldSha, newSha))) {
        await this.gitRepo.setMainRef(repoId, oldSha);
        return {
          stdout: PktReportBuilder.reject(
            'Non-fast-forward push rejected; pull latest changes first',
            { sideband },
          ),
        };
      }

      try {
        const res = await this.applyPush(repoId, oldSha, newSha, userId);
        this.logger.log(
          `git push ${repoId} (${newSha.slice(0, 7)}): +${res.created.length} ~${res.updated.length} -${res.deleted.length}`,
        );
        return { stdout: rpc.stdout };
      } catch (err: unknown) {
        await this.gitRepo.setMainRef(repoId, oldSha).catch(() => undefined);
        if (err instanceof GitBridgeError)
          return { stdout: PktReportBuilder.reject(err.message, { sideband }) };
        throw err;
      }
    });
  }

  public async materialize(repoId: string): Promise<string> {
    await this.gitRepo.ensureBare(repoId);
    const { spaceId, pageId, ownerId } = await this.repo.resolveTarget(repoId);
    let nodes = await this.structure.getAllNodes(spaceId, undefined, pageId);

    const flushed = await this.flushLiveDocs(spaceId, nodes);
    if (flushed.length > 0)
      nodes = await this.structure.getAllNodes(spaceId, undefined, pageId);

    const fingerprint = computeWorkspaceFingerprint(nodes);
    const cached = this.materializedCache.get(repoId);
    const currentHead = cached ? await this.gitRepo.resolveRef(repoId) : null;
    if (
      cached &&
      currentHead === cached.headOid &&
      cached.fingerprint === fingerprint
    ) {
      return cached.headOid;
    }

    const prevNodeOids =
      cached && currentHead === cached.headOid ? cached.nodeOids : null;
    const leaves = nodes.filter((n) => n.type !== 'FOLDER' && n.path !== '/');
    const docsNeeded = leaves.filter((n) => {
      if (!n.docId) return false;
      const sig = buildNodeSignature(n);
      const hit = sig ? prevNodeOids?.get(n.path) : undefined;
      return !hit || hit.sig !== sig;
    });

    const docs =
      docsNeeded.length === 0
        ? new Map<string, DocSnapshot>()
        : docsNeeded.length <= 8 && typeof this.docstore.getDoc === 'function'
          ? await this.fetchSpecificDocs(
              spaceId,
              docsNeeded.map((n) => n.docId!),
            )
          : await this.prefetchDocs(spaceId, pageId);

    const items = await mapWithConcurrency(
      leaves,
      FILE_CONCURRENCY,
      async (
        node,
      ): Promise<{ entry: BlobEntry; sig: string | null } | null> => {
        let pathVo: RepoPathVo;
        try {
          pathVo = RepoPathVo.fromProject(node.path);
        } catch (_err: unknown) {
          // Skip nodes with invalid repository path syntax
          return null;
        }

        const sig = buildNodeSignature(node);
        const reused = sig ? prevNodeOids?.get(node.path) : undefined;
        if (reused && reused.sig === sig) {
          return { entry: { path: pathVo, oid: reused.oid }, sig };
        }

        if (node.docId) {
          const doc = docs.get(node.docId);
          if (!doc || doc.deleted) return null;
          return {
            entry: {
              path: pathVo,
              content: Buffer.from(doc.lines.join('\n'), 'utf8'),
            },
            sig,
          };
        }

        if (node.fileId) {
          try {
            const { stream } = await this.filestore.openReadStream(
              spaceId,
              node.fileId,
            );
            return {
              entry: { path: pathVo, content: await readStream(stream) },
              sig,
            };
          } catch (_err: unknown) {
            // Skip unreadable binary blobs during tree materialization
            return null;
          }
        }
        return null;
      },
    );

    const validItems = items.filter(
      (x): x is { entry: BlobEntry; sig: string | null } => x !== null,
    );
    const author = await this.resolveAuthor(ownerId);
    const { headOid, treeOid, oidsByRepoPath } = await this.gitRepo.commitTree(
      repoId,
      validItems.map((x) => x.entry),
      'Update on Flux',
      author,
    );

    const nextNodeOids = new Map<string, MaterializedNodeOid>();
    for (const item of validItems) {
      const oid = oidsByRepoPath?.get(item.entry.path.repo) ?? item.entry.oid;
      if (item.sig && oid)
        nextNodeOids.set(item.entry.path.project, { sig: item.sig, oid });
    }
    this.materializedCache.set(repoId, {
      fingerprint,
      headOid,
      treeOid,
      nodeOids: nextNodeOids,
    });
    if (pageId)
      await this.repo
        .upsertRepoState(pageId, headOid, treeOid)
        .catch(() => undefined);
    return headOid;
  }

  public async applyPush(
    repoId: string,
    oldSha: string | null,
    newSha: string,
    userId?: string,
  ): Promise<PushSummary> {
    this.materializedCache.delete(repoId);
    const ctx: PushApplierContext = {
      logger: this.logger,
      repo: this.repo,
      gitRepo: this.gitRepo,
      pack: this.pack,
      docstore: this.docstore,
      filestore: this.filestore,
      structure: this.structure,
      snapshots: this.snapshots,
      createStrategies: this.createStrategies,
      flushLiveDocs: (spaceId, nodes) => this.flushLiveDocs(spaceId, nodes),
      prefetchDocs: (spaceId, pageId) => this.prefetchDocs(spaceId, pageId),
      publishDocChange: (spaceId, docId, lines, version) =>
        this.publishDocChange(spaceId, docId, lines, version),
    };
    const res = await executeApplyPushHelper(
      ctx,
      repoId,
      oldSha,
      newSha,
      userId,
    );
    this.materializedCache.delete(repoId);
    return res;
  }

  private async flushLiveDocs(
    spaceId: string,
    nodes: ReadonlyArray<{ docId?: string | null }>,
  ): Promise<string[]> {
    const ids = nodes.filter((n) => Boolean(n.docId)).map((n) => n.docId!);
    return ids.length === 0
      ? []
      : this.live.flushDocs(spaceId, ids).catch(() => []);
  }

  private async fetchSpecificDocs(
    spaceId: string,
    docIds: readonly string[],
  ): Promise<Map<string, DocSnapshot>> {
    const map = new Map<string, DocSnapshot>();
    const results = await mapWithConcurrency(docIds, FILE_CONCURRENCY, (id) =>
      this.docstore
        .getDoc(spaceId, id, { includeDeleted: true })
        .catch(() => null),
    );
    for (const doc of results) {
      const id = doc?._id ?? doc?.id;
      if (doc && id) {
        map.set(id, {
          lines: doc.lines || [],
          version: doc.version ?? 1,
          deleted: Boolean(doc.deleted),
        });
      }
    }
    return map;
  }

  private async prefetchDocs(
    spaceId: string,
    pageId?: string,
  ): Promise<Map<string, DocSnapshot>> {
    const map = new Map<string, DocSnapshot>();
    const list = await this.docstore
      .getAllDocs(spaceId, pageId)
      .catch(() => []);
    for (const doc of list) {
      if (doc._id) {
        map.set(doc._id, {
          lines: doc.lines || [],
          version: doc.version ?? 1,
          deleted: Boolean(doc.deleted),
        });
      }
    }
    return map;
  }

  private async resolveAuthor(
    userId?: string | null,
  ): Promise<Partial<GitAuthor> | undefined> {
    if (!userId || !this.users) return undefined;
    try {
      const found = (await this.users.resolveUserNames([userId])).get(userId);
      return found?.name ? { name: found.name } : undefined;
    } catch (_err: unknown) {
      // Fall back to default commit author when user lookup fails
      return undefined;
    }
  }

  private publishDocChange(
    spaceId: string,
    docId: string,
    lines: string[],
    version: number,
  ): Promise<void> {
    return this.eventBus.publish({
      type: 'page.document.mutated',
      projectId: spaceId,
      docId,
      lines,
      policy: { mode: 'overwrite', reason: 'git-sync' },
      version,
      source: 'git-bridge',
      occurredAt: Date.now(),
    });
  }
}
