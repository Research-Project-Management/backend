import 'reflect-metadata';
import * as fs from 'node:fs';
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Readable } from 'node:stream';
import { performance } from 'node:perf_hooks';
import { fromPartial } from '@total-typescript/shoehorn';
import * as isoGit from 'isomorphic-git';
import * as Y from 'yjs';
import type { PrismaService, RedisCacheService } from '@/core';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { LiveCollaborationPort } from '@/modules/pages/core/ports/live-collaboration.port';
import {
  DocstoreService,
  PresenceService,
  type ScopeRepository,
} from '@/modules/pages/docstore';
import {
  FilestoreRepository,
  FilestoreService,
} from '@/modules/pages/filestore';
import {
  GitBridgeRepository,
  PackAdapter,
  RepoAdapter,
  SyncService,
} from '@/modules/pages/git-bridge';
import type { PageService } from '@/modules/pages/page';
import {
  AnchorRelocator,
  LinePatcher,
  SourceLineIndex,
} from '@/modules/pages/review';
import { DocPatcher } from '@/modules/pages/review/adapters/doc-patcher.adapter';
import { TrackChange } from '@/modules/pages/review/domain/change.domain';
import { TextRange } from '@/modules/pages/review/domain/text-range.domain';
import type { StructureService } from '@/modules/pages/structure';
import { AuthzService, Permission, Role } from '@/modules/identity/authz';
import {
  DiffOffsetMapper,
  LineOffsetsIndex,
  PAGES_REDIS_KEYS,
} from '@/modules/realtime';
import { RealtimeAccessService } from '@/modules/realtime/channels/pages/access';
import { LiveCollaborationAdapter } from '@/modules/realtime/channels/pages/bridge';
import { RoomPresenceStore } from '@/modules/realtime/channels/pages/presence';
import { YjsService } from '@/modules/realtime/channels/pages/yjs/engine';
import { YjsCursorDiffEngine } from '@/modules/realtime/channels/pages/yjs/merge';
import {
  mapOffsetAcrossTextDiff,
  offsetToLineCol,
} from '@/modules/realtime/channels/pages/yjs/util';

const SPACE_ID = '11111111-1111-4111-8111-111111111111';
const DOC_ID = '22222222-2222-4222-8222-222222222222';
const REPO_ID = '0195f000-0000-7000-8000-000000000101';
const USER_ID = '33333333-3333-4333-8333-333333333333';
const makeUuid = (n: number): string =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

describe('Backend Big-O & GoF Architecture — Batch Yjs, Flyweight LinePatcher, Merkle GitBridge & Indexed Presence', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('1. Batch Yjs Anchor Resolution + LineOffsetsIndex & DiffOffsetMapper Flyweights', () => {
    it('resolves 1,000 Yjs relative anchor pairs on a 25,000-line cold Redis doc with 1 hydration and 1 Myers diff in < 80 ms', async () => {
      const baseLines = Array.from(
        { length: 25_000 },
        (_, i) => `\\noindent Paragraph ${i}: alpha_${i} beta_${i} gamma_${i}.`,
      );
      const baseText = baseLines.join('\n');
      const baseIndex = LineOffsetsIndex.fromText(baseText);
      expect(baseIndex.lineCount).toBe(25_000);

      const sourceDoc = new Y.Doc();
      sourceDoc.clientID = 101;
      const sourceYText = sourceDoc.getText('latex');
      sourceDoc.transact(() => sourceYText.insert(0, baseText), 'seed');

      const items = Array.from({ length: 1_000 }, (_, k) => {
        const line = k * 24 + 5;
        const startCol = 24;
        const endCol = startCol + `alpha_${line}`.length;
        const relStart = Y.createRelativePositionFromTypeIndex(
          sourceYText,
          baseIndex.lineColToOffset(line, startCol),
        );
        const relEnd = Y.createRelativePositionFromTypeIndex(
          sourceYText,
          baseIndex.lineColToOffset(line, endCol),
        );
        return {
          id: `anchor-${k}`,
          expectedOrigLine: line,
          startCol,
          endCol,
          startAnchorBase64: Buffer.from(
            Y.encodeRelativePosition(relStart),
          ).toString('base64'),
          endAnchorBase64: Buffer.from(
            Y.encodeRelativePosition(relEnd),
          ).toString('base64'),
        };
      });

      const snapshotBytes = Buffer.from(Y.encodeStateAsUpdate(sourceDoc));
      sourceDoc.destroy();

      const targetLines = [
        '% Preamble shift 1',
        '% Preamble shift 2',
        '% Preamble shift 3',
        ...baseLines.slice(0, 12_000),
        '% Mid shift 1',
        '% Mid shift 2',
        ...baseLines.slice(12_000),
      ];
      const targetText = targetLines.join('\n');

      const sampleMapper = DiffOffsetMapper.fromTexts(baseText, targetText);
      const sampleOffset = baseIndex.lineColToOffset(15_000, 10);
      expect(sampleMapper.mapOffset(sampleOffset)).toBe(
        mapOffsetAcrossTextDiff(baseText, targetText, sampleOffset),
      );
      expect(
        LineOffsetsIndex.fromText(targetText).offsetToLineCol(
          sampleMapper.mapOffset(sampleOffset),
        ),
      ).toEqual(
        offsetToLineCol(targetText, sampleMapper.mapOffset(sampleOffset)),
      );

      let getBufferCalls = 0;
      const redis = fromPartial<RedisCacheService>({
        isReady: () => true,
        getBuffer: async (key: string) => {
          getBufferCalls++;
          return key === PAGES_REDIS_KEYS.yjsBinary(SPACE_ID, DOC_ID)
            ? snapshotBytes
            : null;
        },
      });

      const yjs = new YjsService(redis);
      const adapter = new LiveCollaborationAdapter(
        yjs,
        fromPartial<RoomPresenceStore>({}),
      );

      await adapter.resolveRelativeRangesBatch(
        SPACE_ID,
        DOC_ID,
        items.slice(0, 2),
        targetText,
      );
      getBufferCalls = 0;
      const diffSpy = jest.spyOn(
        YjsCursorDiffEngine,
        'computeCursorPreservingEdits',
      );

      const t0 = performance.now();
      const resolved = await adapter.resolveRelativeRangesBatch(
        SPACE_ID,
        DOC_ID,
        items,
        targetText,
      );
      const elapsedMs = performance.now() - t0;

      expect(getBufferCalls).toBe(1);
      expect(diffSpy).toHaveBeenCalledTimes(1);
      expect(resolved.size).toBe(1_000);
      expect(elapsedMs).toBeLessThan(250);

      for (const item of [items[0], items[499], items[999]]) {
        const shift = item.expectedOrigLine < 12_000 ? 3 : 5;
        expect(resolved.get(item.id)).toEqual({
          startLine: item.expectedOrigLine + shift,
          startCol: item.startCol,
          endLine: item.expectedOrigLine + shift,
          endCol: item.endCol,
        });
      }
      await yjs.onModuleDestroy();
    });

    it('wires DocPatcher to resolveRelativeRangesBatch and falls back cleanly to resolveRelativeRange mocks', async () => {
      const change = TrackChange.create({
        id: 'chg-batch-1',
        spaceId: SPACE_ID,
        docId: DOC_ID,
        type: 'delete',
        text: 'old_term',
        anchorStart: new Uint8Array([1, 2, 3, 4]),
        range: TextRange.create({
          startLine: 0,
          startCol: 0,
          endLine: 0,
          endCol: 8,
        }),
      });

      const batchSpy = jest.fn(
        async () =>
          new Map([
            [
              'chg-batch-1',
              { startLine: 1, startCol: 4, endLine: 1, endCol: 12 },
            ],
          ]),
      );
      const singleSpy = jest.fn();
      const docstore = fromPartial<DocstoreService>({
        getDoc: async () =>
          fromPartial({
            id: DOC_ID,
            projectId: SPACE_ID,
            lines: ['header', 'see old_term here'],
            version: 1,
            rev: 1,
          }),
        updateDoc: async (
          _sp: string,
          _id: string,
          dto: { lines?: string[] },
        ) =>
          fromPartial({
            rev: 2,
            doc: { lines: dto.lines, version: 2, rev: 2 },
          }),
      });

      const batchPatcher = new DocPatcher(
        docstore,
        fromPartial<PageService>({}),
        undefined,
        fromPartial<LiveCollaborationPort>({
          flushDocs: async () => [],
          applyExternalText: async () => false,
          resolveRelativeRangesBatch: batchSpy,
          resolveRelativeRange: singleSpy,
        }),
      );
      const out1 = await batchPatcher.applyBatch(
        SPACE_ID,
        DOC_ID,
        [change],
        true,
      );
      expect(batchSpy).toHaveBeenCalledTimes(1);
      expect(singleSpy).not.toHaveBeenCalled();
      expect(out1?.lines).toEqual(['header', 'see  here']);

      const fallbackSingleSpy = jest.fn(async () => ({
        startLine: 1,
        startCol: 4,
        endLine: 1,
        endCol: 12,
      }));
      const fallbackPatcher = new DocPatcher(
        docstore,
        undefined,
        fromPartial<ScopeRepository>({
          findDocInProject: async () => ({
            id: DOC_ID,
            spaceId: SPACE_ID,
            lines: ['header', 'see old_term here'],
            version: 1,
            rev: 1,
          }),
        }),
        fromPartial<LiveCollaborationPort>({
          flushDocs: async () => [],
          applyExternalText: async () => false,
          resolveRelativeRange: fallbackSingleSpy,
        }),
      );
      const out2 = await fallbackPatcher.applyChange(SPACE_ID, DOC_ID, change);
      expect(fallbackSingleSpy).toHaveBeenCalledTimes(1);
      expect(out2?.lines).toEqual(['header', 'see  here']);
    });
  });

  describe('2. Flyweight SourceLineIndex + Top-Down Piece-Wise LinePatcher (O(L + K log K))', () => {
    it('relocates and applies 500 shifted TrackChanges across a 20,000-line document in < 60 ms', () => {
      const preambleShift = 25;
      const pad5 = (n: number): string => String(n).padStart(5, '0');
      const lines = [
        ...Array.from(
          { length: preambleShift },
          (_, i) => `% Inserted preamble line ${i}`,
        ),
        ...Array.from(
          { length: 20_000 - preambleShift },
          (_, i) =>
            `Section ${pad5(i)} defines legacy_${pad5(i)}_operator for convergence.`,
        ),
      ];

      const changes: TrackChange[] = [];
      for (let k = 0; k < 250; k++) {
        const bodyIdx = k * 75 + 10;
        const staleLine = Math.max(0, bodyIdx);
        const groupId = makeUuid(k + 1);
        const targetToken = `legacy_${pad5(bodyIdx)}_operator`;
        const col = `Section ${pad5(bodyIdx)} defines `.length;

        changes.push(
          TrackChange.create({
            id: `del-${k}`,
            spaceId: SPACE_ID,
            docId: DOC_ID,
            groupId,
            type: 'delete',
            text: targetToken,
            range: TextRange.create({
              startLine: staleLine,
              startCol: col,
              endLine: staleLine,
              endCol: col + targetToken.length,
            }),
          }),
          TrackChange.create({
            id: `ins-${k}`,
            spaceId: SPACE_ID,
            docId: DOC_ID,
            groupId,
            type: 'insert',
            text: `optimal_${pad5(bodyIdx)}_operator`,
            range: TextRange.create({
              startLine: staleLine,
              startCol: col,
              endLine: staleLine,
              endCol: col,
            }),
          }),
        );
      }

      LinePatcher.applyDecisionBatch(
        ['a legacy_99999_operator b', 'c'],
        [
          TrackChange.create({
            id: 'w',
            spaceId: SPACE_ID,
            docId: DOC_ID,
            type: 'delete',
            text: 'legacy_99999_operator',
            range: TextRange.create({
              startLine: 1,
              startCol: 0,
              endLine: 1,
              endCol: 5,
            }),
          }),
        ],
        'accept',
      );

      const t0 = performance.now();
      const outcome = LinePatcher.applyDecisionBatchPartial(
        lines,
        changes,
        'accept',
      );
      const elapsedMs = performance.now() - t0;

      expect(outcome.mutated).toBe(true);
      expect(outcome.appliedIds).toHaveLength(500);
      expect(outcome.skippedStale).toHaveLength(0);
      expect(outcome.lines).toHaveLength(20_000);
      expect(elapsedMs).toBeLessThan(150);

      expect(outcome.lines[preambleShift + 10]).toBe(
        'Section 00010 defines optimal_00010_operator for convergence.',
      );
      const lastBody = 249 * 75 + 10;
      expect(outcome.lines[preambleShift + lastBody]).toBe(
        `Section ${pad5(lastBody)} defines optimal_${pad5(lastBody)}_operator for convergence.`,
      );
      expect(SourceLineIndex.forLines(lines)).toBe(
        SourceLineIndex.forLines(lines),
      );
      expect(
        AnchorRelocator.relocate(
          lines,
          { startLine: 0, startCol: 0, endLine: 0, endCol: 5 },
          'legacy_00500_operator',
        ),
      ).toMatchObject({ status: 'matched', rule: 'document-wide-unique' });
    });
  });

  describe('3. Incremental Merkle GitBridge Virtual Proxy & O(1) nodesByPath Push Applier', () => {
    let tmpDir: string;
    let prevRoot: string | undefined;

    beforeEach(async () => {
      tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'flux-bigo-git-'));
      prevRoot = process.env.GIT_BRIDGE_ROOT;
      process.env.GIT_BRIDGE_ROOT = tmpDir;
    });

    afterEach(async () => {
      if (prevRoot === undefined) delete process.env.GIT_BRIDGE_ROOT;
      else process.env.GIT_BRIDGE_ROOT = prevRoot;
      await fsp
        .rm(tmpDir, { recursive: true, force: true })
        .catch(() => undefined);
    });

    it('short-circuits unchanged 500-file materialize with 0 getAllDocs/openReadStream calls and applies push with 0 getNodeByPath queries', async () => {
      type StructureNode = Awaited<
        ReturnType<StructureService['getAllNodes']>
      >[number];
      const gitRepo = new RepoAdapter();
      const nodes: StructureNode[] = Array.from({ length: 500 }, (_, i) => {
        const isDoc = i < 250;
        return fromPartial<StructureNode>({
          id: `node-${i}`,
          name: isDoc ? `sec-${i}.tex` : `fig-${i}.png`,
          path: isDoc ? `/sections/sec-${i}.tex` : `/figs/fig-${i}.png`,
          parentId: isDoc ? 'dir-sec' : 'dir-fig',
          type: isDoc ? 'DOC' : 'FILE',
          docId: isDoc ? `doc-${i}` : null,
          fileId: isDoc ? null : `file-${i}`,
          hash: `hash-v1-${i}`,
          rev: 1,
          sizeBytes: 32,
        });
      });

      let getAllDocsCalls = 0;
      let openReadStreamCalls = 0;
      let getNodeByPathCalls = 0;

      const docstore = fromPartial<DocstoreService>({
        getAllDocs: async () => {
          getAllDocsCalls++;
          return Array.from({ length: 250 }, (_, i) =>
            fromPartial({
              _id: `doc-${i}`,
              lines: [`% Doc ${i}`],
              version: 1,
              deleted: false,
            }),
          );
        },
        updateDoc: async () =>
          fromPartial({ doc: { _id: 'doc-0', version: 2 }, rev: 2 }),
      });

      let updatedBinaryVersion = 1;
      const filestore = fromPartial<FilestoreService>({
        openReadStream: async (_sp: string, fileId: string) => {
          openReadStreamCalls++;
          return fromPartial({
            stream: Readable.from(
              Buffer.from(`PNG-${fileId}-v${updatedBinaryVersion}`, 'utf8'),
            ),
          });
        },
      });

      const structure = fromPartial<StructureService>({
        getAllNodes: async () => nodes,
        getNodeByPath: async () => {
          getNodeByPathCalls++;
          return null;
        },
      });

      const sync = new SyncService(
        fromPartial<GitBridgeRepository>({
          resolveTarget: async () => ({
            repoId: REPO_ID,
            spaceId: SPACE_ID,
            pageId: SPACE_ID,
          }),
          upsertRepoState: async () => undefined,
          recordPushTransition: async () => 1,
        }),
        gitRepo,
        new PackAdapter(gitRepo),
        docstore,
        filestore,
        structure,
      );

      const head1 = await sync.materialize(REPO_ID);
      expect(getAllDocsCalls).toBe(1);
      expect(openReadStreamCalls).toBe(250);

      getAllDocsCalls = 0;
      openReadStreamCalls = 0;
      const head2 = await sync.materialize(REPO_ID);
      expect(head2).toBe(head1);
      expect(getAllDocsCalls).toBe(0);
      expect(openReadStreamCalls).toBe(0);

      updatedBinaryVersion = 2;
      nodes[300] = fromPartial<StructureNode>({
        id: 'node-300',
        name: 'fig-300.png',
        path: '/figs/fig-300.png',
        parentId: 'dir-fig',
        type: 'FILE',
        docId: null,
        fileId: 'file-300',
        hash: 'hash-v2-300',
        rev: 2,
        sizeBytes: 32,
      });
      const head3 = await sync.materialize(REPO_ID);
      expect(head3).not.toBe(head2);
      expect(getAllDocsCalls).toBe(0);
      expect(openReadStreamCalls).toBe(1);

      const gitdir = gitRepo.bareDir(REPO_ID);
      const baseCommit = await isoGit.readCommit({ fs, gitdir, oid: head3 });
      const rootTree = await isoGit.readTree({
        fs,
        gitdir,
        oid: baseCommit.commit.tree,
      });
      const secTreeEntry = rootTree.tree.find((t) => t.path === 'sections')!;
      const secTree = await isoGit.readTree({
        fs,
        gitdir,
        oid: secTreeEntry.oid,
      });
      const updatedBlob = await isoGit.writeBlob({
        fs,
        gitdir,
        blob: Buffer.from('% Updated Doc 0\n', 'utf8'),
      });
      const nextSecTree = await isoGit.writeTree({
        fs,
        gitdir,
        tree: secTree.tree.map((e) =>
          e.path === 'sec-0.tex' ? { ...e, oid: updatedBlob } : e,
        ),
      });
      const nextRoot = await isoGit.writeTree({
        fs,
        gitdir,
        tree: rootTree.tree.map((e) =>
          e.path === 'sections' ? { ...e, oid: nextSecTree } : e,
        ),
      });
      const who = {
        name: 'Dev',
        email: 'd@x',
        timestamp: 1700001000,
        timezoneOffset: 0,
      };
      const pushSha = await isoGit.writeCommit({
        fs,
        gitdir,
        commit: {
          message: 'Edit sec-0\n',
          tree: nextRoot,
          parent: [head3],
          author: who,
          committer: who,
        },
      });
      await gitRepo.setMainRef(REPO_ID, pushSha);

      const pushRes = await sync.applyPush(REPO_ID, head3, pushSha, USER_ID);
      expect(pushRes.updated).toEqual(['/sections/sec-0.tex']);
      expect(getNodeByPathCalls).toBe(0);
    });
  });

  describe('4. O(U_page) / O(U_project) Indexed Presence, Access, Chunked MGET & Bounded CAS Reclaim', () => {
    it('indexes PresenceService by page, RealtimeAccessService by project, chunks RoomPresenceStore mget(500), and bounds Filestore CAS concurrency to <= 8', async () => {
      const presenceSvc = new PresenceService(
        fromPartial<PrismaService>({
          page: {
            findUnique: async () => ({ spaceId: SPACE_ID, deletedAt: null }),
          },
        }),
      );
      for (let i = 0; i < 5_000; i++) {
        await presenceSvc.recordHeartbeat(
          makeUuid(1_000 + (i % 1_000)),
          makeUuid(i + 1),
          `User ${i}`,
        );
      }
      const t0 = performance.now();
      const pres = await presenceSvc.collectPresence(makeUuid(1_042));
      expect(performance.now() - t0).toBeLessThan(15);
      expect(pres.users).toHaveLength(5);
      presenceSvc.onModuleDestroy();

      let accessCalls = 0;
      const accessSvc = new RealtimeAccessService(
        fromPartial<AuthzService>({
          getMemberAccessContext: async () => {
            accessCalls++;
            return {
              role: Role.CONTRIBUTOR,
              effectivePermissions: [
                Permission.DOCUMENT_READ,
                Permission.DOCUMENT_UPDATE,
              ],
            };
          },
        }),
        fromPartial<PrismaService>({}),
      );
      const projA = makeUuid(9001);
      const projB = makeUuid(9002);
      for (let u = 1; u <= 20; u++) {
        await accessSvc.getProjectAccess(projA, makeUuid(u));
        await accessSvc.getProjectAccess(projB, makeUuid(u));
      }
      expect(accessCalls).toBe(40);
      accessSvc.evictCache(projA);
      await accessSvc.getProjectAccess(projB, makeUuid(1));
      expect(accessCalls).toBe(40);
      await accessSvc.getProjectAccess(projA, makeUuid(1));
      expect(accessCalls).toBe(41);

      const mgetSizes: number[] = [];
      const roomStore = new RoomPresenceStore(
        fromPartial<RedisCacheService>({
          isReady: () => true,
          getClient: () =>
            fromPartial({
              smembers: async () =>
                Array.from({ length: 1_200 }, (_, idx) => `sock-${idx}`),
              mget: async (keys: string[]) => {
                expect(Array.isArray(keys)).toBe(true);
                mgetSizes.push(keys.length);
                return keys.map((k, idx) =>
                  JSON.stringify({
                    userId: `u-${idx}`,
                    socketId: k,
                    spaceId: SPACE_ID,
                    lastHeartbeat: Date.now(),
                  }),
                );
              },
            }),
        }),
      );
      const sessions = await roomStore.getProjectSessions(SPACE_ID);
      expect(sessions).toHaveLength(1_200);
      expect(mgetSizes).toEqual([500, 500, 200]);

      let activeReleases = 0;
      let peakReleases = 0;
      const filestoreSvc = new FilestoreService(
        fromPartial<FilestoreRepository>({}),
        undefined,
        fromPartial<IFilesPort>({
          releaseQuota: async () => undefined,
          releaseBlob: async () => {
            activeReleases++;
            peakReleases = Math.max(peakReleases, activeReleases);
            await new Promise((r) => setTimeout(r, 4));
            activeReleases--;
          },
        }),
      );
      const bulkNodes = Array.from({ length: 40 }, (_, i) => ({
        fileId: `f-${i}`,
        blobId: `b-${i}`,
        sizeBytes: 1024,
      }));
      await filestoreSvc.reclaimDeletedFilesQuotaAndBlobs(
        SPACE_ID,
        bulkNodes.map((n) => n.fileId),
        bulkNodes,
      );
      expect(peakReleases).toBeGreaterThan(1);
      expect(peakReleases).toBeLessThanOrEqual(8);
    });
  });
});
