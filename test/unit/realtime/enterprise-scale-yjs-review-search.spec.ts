import 'reflect-metadata';
import { BadRequestException } from '@nestjs/common';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import { fromPartial } from '@total-typescript/shoehorn';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import type { AuthenticatedRequest, DistributedLockService, PrismaService, RedisCacheService } from '@/core';
import { BibConcurrencyConflictException, BibtexParser, CitationsService, buildBibEntryFromInput } from '@/modules/pages/citations';
import { CitationsRepository } from '@/modules/pages/citations/repositories/citations.repository';
import { DocModifiedError, type DocstoreService, LineArray, type ScopeRepository, SearchReplaceService } from '@/modules/pages/docstore';
import { validateSafeRegex } from '@/modules/pages/docstore/domain/text-replace';
import type { PageService } from '@/modules/pages/page';
import { SuggestionsService } from '@/modules/pages/review';
import { DocPatcher } from '@/modules/pages/review/adapters/doc-patcher.adapter';
import { ReviewRepository } from '@/modules/pages/review/review.repository';
import type { PageNodeEntity, StructureService } from '@/modules/pages/structure';
import { PAGES_REDIS_KEYS } from '@/modules/realtime';
import { applyRedisSnapshotHelper } from '@/modules/realtime/channels/pages/yjs/cluster';
import { YjsService } from '@/modules/realtime/channels/pages/yjs/engine';
import { YjsCursorDiffEngine } from '@/modules/realtime/channels/pages/yjs/merge';
import { YjsUpdateValidator } from '@/modules/realtime/channels/pages/yjs/sync';
import { lineColToOffset, offsetToLineCol } from '@/modules/realtime/channels/pages/yjs/util';

const DATASET_ROOT = path.resolve(__dirname, '../../../../datasets/overleaf');
const describeIfDataset = fs.existsSync(DATASET_ROOT) ? describe : describe.skip;

type PatchTuple = [number, number, string];
interface SequentialTrace { startContent: string; endContent: string; txns: Array<{ patches: PatchTuple[] }> }
interface ConcurrentTrace {
  endContent: string;
  numAgents: number;
  txns: Array<{ parents: number[]; numChildren?: number; agent: number; patches: PatchTuple[] }>;
}
interface BulkSuggestionFixture {
  suggestions: Array<{
    id: string; groupId: string; type: 'delete' | 'insert'; originalText: string; suggestedText: string;
    startLine: number; endLine: number; startCol: number; endCol: number;
  }>;
}
interface RedosFixture {
  redosQueries: Array<{ id: string; query: string; useRegex: boolean; adversarialLine?: string; maxAllowedSnippetChars?: number }>;
}

const deterministicUuid = (seed: string): string => {
  const h = crypto.createHash('sha256').update(seed).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const readGunzipJson = <T>(rel: string): T =>
  JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(DATASET_ROOT, rel))).toString('utf8')) as T;
const readDatasetText = (rel: string): string =>
  fs.readFileSync(path.join(DATASET_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');

function wrapUpdateFrame(update: Uint8Array): Buffer {
  const enc = encoding.createEncoder();
  syncProtocol.writeUpdate(enc, update);
  return Buffer.from(encoding.toUint8Array(enc));
}

function walkFilesRecursively(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFilesRecursively(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function createInMemoryRedis() {
  const buffers = new Map<string, Buffer>();
  const kv = new Map<string, unknown>();
  const redis = fromPartial<RedisCacheService>({
    isReady: () => true,
    getBuffer: async (k: string) => buffers.get(k) ?? null,
    setBuffer: async (k: string, v: Buffer) => { buffers.set(k, Buffer.from(v)); },
    get: async <T>(k: string) => (kv.get(k) as T | undefined) ?? null,
    set: async (k: string, v: unknown) => { kv.set(k, v); },
    del: async (k: string) => { buffers.delete(k); kv.delete(k); },
  });
  return { buffers, redis };
}

function createOccDocstore(spaceId: string, initial: Record<string, string[]>) {
  const store = new Map<string, { lines: string[]; rev: number; version: number }>();
  for (const [id, lines] of Object.entries(initial)) store.set(id, { lines: [...lines], rev: 1, version: 1 });
  const service = fromPartial<DocstoreService>({
    getDoc: async (_sp: string, docId: string) => {
      const cur = store.get(docId) ?? { lines: [''], rev: 1, version: 1 };
      return { id: docId, projectId: spaceId, ...cur, lines: [...cur.lines], deleted: false };
    },
    updateDoc: async (_sp: string, docId: string, input: { lines: string[]; version?: number; expectedRev?: number }) => {
      const cur = store.get(docId) ?? { lines: [''], rev: 1, version: 1 };
      if (input.expectedRev !== undefined && cur.rev !== input.expectedRev) throw new DocModifiedError(docId);
      const next = { lines: [...input.lines], rev: cur.rev + 1, version: input.version ?? cur.version + 1 };
      store.set(docId, next);
      return { rev: next.rev, version: next.version, doc: { id: docId, projectId: spaceId, ...next, lines: [...next.lines] } };
    },
  });
  return { store, service };
}

describeIfDataset('Enterprise Scale — Yjs 260k Ops, Myers Cursor Diff, 160-Suggestion Batch, ReDoS & Bib Concurrency', () => {
  const SPACE_ID = '11111111-2222-4333-8444-555555555555';
  const PAGE_ID = '22222222-3333-4444-8555-666666666666';
  const USER_ID = '33333333-4444-4555-8666-777777777777';
  const activeYjs: YjsService[] = [];

  afterEach(async () => {
    while (activeYjs.length > 0) await activeYjs.pop()?.onModuleDestroy();
    jest.restoreAllMocks();
  });

  it('replays 259,778 automerge keystrokes without per-op state encoding and compacts >2 MiB cold snapshots', async () => {
    const { buffers, redis } = createInMemoryRedis();
    const autoDocId = deterministicUuid('doc-automerge-260k');
    const bloatDocId = deterministicUuid('doc-tombstone-bloat-2mb');
    const { store, service: docstore } = createOccDocstore(SPACE_ID, { [autoDocId]: [''], [bloatDocId]: ['S'.repeat(300)] });
    const validator = new YjsUpdateValidator();
    const postValidateSpy = jest.spyOn(validator, 'validatePostApplySize');
    const yjs = new YjsService(redis, docstore, validator);
    activeYjs.push(yjs);

    const automerge = readGunzipJson<SequentialTrace>('01-core-editing-traces/upstream/automerge-paper.json.gz');
    expect(automerge.txns).toHaveLength(259_778);

    const authorDoc = new Y.Doc();
    authorDoc.clientID = 42;
    const authorText = authorDoc.getText('latex');
    for (let start = 0; start < automerge.txns.length; start += 2_000) {
      const end = Math.min(start + 2_000, automerge.txns.length);
      let batchUpdate: Uint8Array | null = null;
      const onUpd = (u: Uint8Array) => { batchUpdate = batchUpdate ? Y.mergeUpdates([batchUpdate, u]) : u; };
      authorDoc.on('update', onUpd);
      authorDoc.transact(() => {
        for (let idx = start; idx < end; idx++) {
          for (const [pos, del, ins] of automerge.txns[idx].patches) {
            if (del > 0) authorText.delete(pos, del);
            if (ins.length > 0) authorText.insert(pos, ins);
          }
        }
      }, 'author');
      authorDoc.off('update', onUpd);
      if (batchUpdate) await yjs.handleSyncUpdate(SPACE_ID, autoDocId, wrapUpdateFrame(batchUpdate), 'sock-auto');
    }
    authorDoc.destroy();

    expect(postValidateSpy).toHaveBeenCalled();
    expect(postValidateSpy.mock.results.every((r) => r.value === null)).toBe(true);
    await yjs.flushDoc(SPACE_ID, autoDocId);
    expect(store.get(autoDocId)?.lines.join('\n')).toBe(automerge.endContent);

    const sessionAfterFlush = await yjs.getOrCreateDoc(SPACE_ID, autoDocId);
    await yjs.applyExternalTextAndSyncRedis(
      SPACE_ID, autoDocId, 'stale regressed text',
      { mode: 'overwrite', reason: 'rest-force' },
      (sessionAfterFlush.lastFlushedRev ?? 2) - 1,
    );
    expect(sessionAfterFlush.yText.toString()).toBe(automerge.endContent);

    const bloatSession = await yjs.getOrCreateDoc(SPACE_ID, bloatDocId);
    const seed = Y.encodeStateAsUpdate(bloatSession.doc);
    for (let c = 0; c < 265; c++) {
      const sub = new Y.Doc();
      sub.clientID = 10_000 + c;
      Y.applyUpdate(sub, seed);
      const st = sub.getText('latex');
      let u: Uint8Array | null = null;
      const onUpd = (chunk: Uint8Array) => { u = u ? Y.mergeUpdates([u, chunk]) : chunk; };
      sub.on('update', onUpd);
      sub.transact(() => {
        for (let i = 0; i < 400; i++) {
          st.insert(c + 1, 'x');
          st.insert(c + 2, 'y');
          st.delete(c + 2, 1);
        }
      });
      sub.off('update', onUpd);
      if (u) await yjs.handleSyncUpdate(SPACE_ID, bloatDocId, wrapUpdateFrame(u), `churn-${c}`);
      sub.destroy();
    }
    expect(Y.encodeStateAsUpdate(bloatSession.doc).byteLength).toBeGreaterThan(2 * 1024 * 1024);
    const expectedCompactedText = bloatSession.yText.toString();

    await yjs.evictDoc(SPACE_ID, bloatDocId);
    const redisBin = buffers.get(PAGES_REDIS_KEYS.yjsBinary(SPACE_ID, bloatDocId));
    expect(redisBin!.byteLength).toBeLessThan(150 * 1024);
    const rehydrated = new Y.Doc();
    applyRedisSnapshotHelper(rehydrated, redisBin!, 'verify');
    expect(rehydrated.getText('latex').toString()).toBe(expectedCompactedText);
    rehydrated.destroy();
  });

  it('replays full 23,136-op clownschool & 26,078-op friendsforever concurrent CRDT DAGs to exact convergence', async () => {
    const clownDocId = deterministicUuid('doc-clownschool-full');
    const friendsDocId = deterministicUuid('doc-friendsforever-full');
    const { store, service: docstore } = createOccDocstore(SPACE_ID, { [clownDocId]: [''], [friendsDocId]: [''] });
    const yjs = new YjsService(undefined, docstore, new YjsUpdateValidator());
    activeYjs.push(yjs);

    for (const [relGz, targetDocId] of [
      ['01-core-editing-traces/upstream/clownschool-concurrent.json.gz', clownDocId],
      ['01-core-editing-traces/upstream/friendsforever-concurrent.json.gz', friendsDocId],
    ] as const) {
      const trace = readGunzipJson<ConcurrentTrace>(relGz);
      const peers = Array.from({ length: trace.numAgents }, (_, idx) => {
        const d = new Y.Doc();
        d.clientID = 500 + idx;
        d.getText('latex');
        return d;
      });
      const seen = Array.from({ length: trace.numAgents }, () => new Uint8Array(trace.txns.length));
      const txUpdates: Array<Uint8Array | null> = new Array(trace.txns.length).fill(null);
      const outbound: Uint8Array[] = [];
      let totalOps = 0;
      let i = 0;

      while (i < trace.txns.length) {
        const ag = trace.txns[i].agent;
        const stack = [...trace.txns[i].parents];
        const toApply: number[] = [];
        while (stack.length > 0) {
          const cur = stack.pop()!;
          if (seen[ag][cur]) continue;
          seen[ag][cur] = 1;
          toApply.push(cur);
          for (const p of trace.txns[cur].parents) if (!seen[ag][p]) stack.push(p);
        }
        if (toApply.length > 0) {
          toApply.sort((a, b) => a - b);
          const parentUpdates = toApply.map((k) => txUpdates[k]).filter((u): u is Uint8Array => Boolean(u && u.byteLength > 0));
          if (parentUpdates.length > 0) {
            Y.applyUpdate(peers[ag], parentUpdates.length === 1 ? parentUpdates[0] : Y.mergeUpdates(parentUpdates), 'dag');
          }
        }
        let end = i + 1;
        while (
          end < trace.txns.length &&
          trace.txns[end - 1].numChildren === 1 &&
          trace.txns[end].agent === ag &&
          trace.txns[end].parents.length === 1 &&
          trace.txns[end].parents[0] === end - 1
        ) {
          end++;
        }
        let captured: Uint8Array | null = null;
        const onUpd = (u: Uint8Array) => { captured = captured ? Y.mergeUpdates([captured, u]) : u; };
        peers[ag].on('update', onUpd);
        peers[ag].transact(() => {
          const yText = peers[ag].getText('latex');
          for (let j = i; j < end; j++) {
            seen[ag][j] = 1;
            for (const [pos, del, ins] of trace.txns[j].patches) {
              if (del > 0) yText.delete(pos, del);
              if (ins.length > 0) yText.insert(pos, ins);
              totalOps++;
            }
          }
        }, `agent-${ag}`);
        peers[ag].off('update', onUpd);
        txUpdates[end - 1] = captured;
        if (captured) outbound.push(captured);
        i = end;
        if ((outbound.length >= 600 || i === trace.txns.length) && outbound.length > 0) {
          const merged = Y.mergeUpdates(outbound.splice(0, outbound.length));
          await yjs.handleSyncUpdate(SPACE_ID, targetDocId, wrapUpdateFrame(merged), 'dag-batch');
        }
      }
      expect(totalOps).toBeGreaterThan(23_000);
      peers.forEach((p) => p.destroy());
      await yjs.flushDoc(SPACE_ID, targetDocId);
      expect(store.get(targetDocId)?.lines.join('\n')).toBe(trace.endContent);
    }
  });

  it('preserves collaborator RelativePosition cursor at line 4,000 with <200 tombstone bytes on 27,483-line phd_dissertation.tex multi-site edit', () => {
    const rawDissertation = readDatasetText('08-search-regex-corpus/upstream/phd_dissertation.tex');
    const lines = rawDissertation.split('\n');
    expect(lines.length).toBeGreaterThan(25_000);

    const doc = new Y.Doc();
    doc.clientID = 77;
    const yText = doc.getText('latex');
    doc.transact(() => { yText.insert(0, rawDissertation); }, 'init');

    const cursorLine = 4_000;
    const cursorCol = Math.min(12, lines[cursorLine].length);
    const relCursor = Y.createRelativePositionFromTypeIndex(yText, lineColToOffset(rawDissertation, cursorLine, cursorCol));

    const modifiedLines = [...lines];
    modifiedLines[14] = `${modifiedLines[14]} % [edited-line-15]`;
    modifiedLines[8_499] = `${modifiedLines[8_499]} % [edited-line-8500]`;
    const nextDissertation = modifiedLines.join('\n');

    let capturedUpdate: Uint8Array | null = null;
    doc.on('update', (u: Uint8Array) => { capturedUpdate = capturedUpdate ? Y.mergeUpdates([capturedUpdate, u]) : u; });

    const edits = YjsCursorDiffEngine.applyEditsToYText(doc, yText, rawDissertation, nextDissertation, 'rest-rebase');
    expect(edits).toHaveLength(2);
    expect(yText.toString()).toBe(nextDissertation);
    expect(capturedUpdate!.byteLength).toBeLessThan(200);

    const resolvedAbs = Y.createAbsolutePositionFromRelativePosition(relCursor, doc);
    expect(offsetToLineCol(yText.toString(), resolvedAbs!.index)).toEqual({ line: cursorLine, col: cursorCol });
    doc.destroy();
  });

  it('resolves 158/160 suggestions (79/80 pairs) atomically in 1 SQL updateMany claim when 1 suggestion is stale', async () => {
    const manuscript = readDatasetText('16-enterprise-scale-and-chaos/scale-03-bulk-review-storm/manuscript-180lines.tex');
    const fixture = JSON.parse(readDatasetText('16-enterprise-scale-and-chaos/scale-03-bulk-review-storm/bulk-160-suggestions-80-comments.json')) as BulkSuggestionFixture;
    expect(fixture.suggestions).toHaveLength(160);

    const docId = deterministicUuid('doc-bulk-160-storm');
    const { store, service: docstore } = createOccDocstore(SPACE_ID, { [docId]: LineArray.textToLines(manuscript) });

    interface ChangeRow {
      id: string; docId: string; groupId: string | null; type: 'delete' | 'insert'; status: 'pending' | 'accepted' | 'rejected';
      text: string; startLine: number; startCol: number; endLine: number; endCol: number;
      anchorStart: Uint8Array<ArrayBuffer> | null; anchorEnd: Uint8Array<ArrayBuffer> | null;
      baseDocRev: number | null; createdById: string | null; resolvedById: string | null; resolvedAt: Date | null;
      createdAt: Date; updatedAt: Date; version: number; doc: { spaceId: string; pageId: string };
    }
    const changeRows = new Map<string, ChangeRow>();
    let updateManyCalls = 0;

    const prisma = fromPartial<PrismaService>({
      $transaction: async <T>(fn: (tx: PrismaService) => Promise<T>) => fn(prisma),
      docChange: {
        upsert: async (args: { create: Omit<ChangeRow, 'version' | 'doc'> }) => {
          const row: ChangeRow = { ...args.create, version: 1, doc: { spaceId: SPACE_ID, pageId: PAGE_ID } };
          changeRows.set(row.id, row);
          return row;
        },
        findMany: async (args: { where?: { id?: { in: string[] }; status?: string; resolvedAt?: Date } }) => {
          const idFilter = args?.where?.id?.in ? new Set(args.where.id.in) : null;
          return [...changeRows.values()].filter(
            (r) =>
              (!idFilter || idFilter.has(r.id)) &&
              (!args?.where?.status || r.status === args.where.status) &&
              (!args?.where?.resolvedAt || r.resolvedAt?.getTime() === args.where.resolvedAt.getTime()),
          );
        },
        updateMany: async (args: {
          where: { id: { in: string[] }; status: string };
          data: { status: 'pending' | 'accepted' | 'rejected'; resolvedAt: Date | null; resolvedById: string | null };
        }) => {
          updateManyCalls++;
          let count = 0;
          for (const id of args.where.id.in) {
            const row = changeRows.get(id);
            if (row && row.status === args.where.status) {
              Object.assign(row, { status: args.data.status, resolvedAt: args.data.resolvedAt, resolvedById: args.data.resolvedById, version: row.version + 1 });
              count++;
            }
          }
          return { count };
        },
      },
    });
    const scopeRepo = fromPartial<ScopeRepository>({
      findDocInProject: async () => ({ id: docId, spaceId: SPACE_ID, pageId: PAGE_ID, ...store.get(docId)! }),
      getPrisma: () => prisma,
    });
    const pageService = fromPartial<PageService>({
      resolveActiveProjectId: () => SPACE_ID,
      resolveProjectId: async () => SPACE_ID,
      getHydratedDocLines: async (rec: { lines?: unknown }) => (Array.isArray(rec.lines) ? rec.lines.filter((x): x is string => typeof x === 'string') : []),
    });
    const service = new SuggestionsService(new ReviewRepository(prisma), new DocPatcher(docstore, pageService, scopeRepo), scopeRepo, fromPartial({ resolveUserNames: async () => new Map() }), pageService);
    const authReq = fromPartial<AuthenticatedRequest>({ user: { id: USER_ID, email: 'pi@lab.edu' } });
    const poisonedGroupUuid = deterministicUuid(`group:${fixture.suggestions[0].groupId}`);
    for (let i = 0; i < fixture.suggestions.length; i++) {
      const s = fixture.suggestions[i];
      await service.create(docId, { groupId: deterministicUuid(`group:${s.groupId}`), type: s.type, originalText: i === 0 ? 'POISON_STALE_TEXT_NOT_IN_DOC' : s.originalText, suggestedText: s.suggestedText, fromLine: s.startLine, toLine: s.endLine, fromColumn: s.startCol, toColumn: s.endCol }, authReq, SPACE_ID, SPACE_ID);
    }

    updateManyCalls = 0;
    const outcome = await service.batchResolve(docId, SPACE_ID, true, undefined, USER_ID);
    expect(outcome.resolvedCount).toBe(158);
    expect(outcome.skippedIds).toHaveLength(2);
    expect(updateManyCalls).toBe(2);

    const stillPending = [...changeRows.values()].filter((r) => r.status === 'pending');
    expect(stillPending).toHaveLength(2);
    expect(stillPending.every((r) => r.groupId === poisonedGroupUuid)).toBe(true);

    const updatedText = store.get(docId)!.lines.join('\n');
    expect(updatedText).toContain('baseline_metric_1_2');
    expect(updatedText).not.toContain('calibrated_operator_1_2');
    expect(updatedText).toContain('calibrated_operator_1_4');
    expect(updatedText).toContain('calibrated_operator_20_8');
  });

  it('rejects evil ReDoS patterns in <50ms, windows 1.03 MB single-line pgfplots snippets (<100 KB), and bounds 500-file replace concurrency to <=8', async () => {
    const redosCases = JSON.parse(readDatasetText('16-enterprise-scale-and-chaos/scale-02-pathological-inputs/redos-and-corrupt-aux-cases.json')) as RedosFixture;
    const oneMbTex = readDatasetText('16-enterprise-scale-and-chaos/scale-02-pathological-inputs/single-line-1mb-pgfplots.tex');
    expect(oneMbTex.length).toBeGreaterThan(1_000_000);

    const monographDir = path.join(DATASET_ROOT, '16-enterprise-scale-and-chaos/scale-01-500file-monograph');
    const monographFiles = walkFilesRecursively(monographDir).filter((f) => /\.(tex|bib|sty)$/i.test(f));
    expect(monographFiles.length).toBeGreaterThanOrEqual(485);

    const docRows = [
      {
        id: deterministicUuid('doc-1mb-pgfplots'), lastKnownPath: 'single-line-1mb-pgfplots.tex',
        lines: oneMbTex.split('\n'), version: 1, rev: 1, inStorage: false, node: { path: '/single-line-1mb-pgfplots.tex' },
      },
      ...monographFiles.map((fullPath, idx) => {
        const rel = path.relative(monographDir, fullPath).replace(/\\/g, '/');
        return {
          id: deterministicUuid(`mono:${idx}:${rel}`), lastKnownPath: rel,
          lines: fs.readFileSync(fullPath, 'utf8').replace(/\r\n/g, '\n').split('\n'),
          version: 1, rev: 1, inStorage: false, node: { path: `/${rel}` },
        };
      }),
    ];

    let inFlightUpdates = 0;
    let peakUpdates = 0;
    const prisma = fromPartial<PrismaService>({
      pageDoc: {
        findMany: async (args?: { where?: { id?: { in?: string[] } } }) => {
          const filter = args?.where?.id?.in ? new Set(args.where.id.in) : null;
          return filter ? docRows.filter((d) => filter.has(d.id)) : docRows;
        },
      },
    });
    const docstore = fromPartial<DocstoreService>({
      updateDoc: async (_sp: string, docId: string, input: { lines: string[]; version: number }) => {
        inFlightUpdates++;
        peakUpdates = Math.max(peakUpdates, inFlightUpdates);
        await new Promise((r) => setTimeout(r, 2));
        inFlightUpdates--;
        return { rev: 2, version: input.version, doc: { id: docId, version: input.version } };
      },
    });

    const searchSvc = new SearchReplaceService(prisma, docstore);
    const evilPatterns = [
      ...redosCases.redosQueries.filter((q) => q.adversarialLine).map((q) => q.query),
      '(a|a)+$', '(a+){2,}$', '(\\w+|\\d+)+$', '(a+)\\1+$', '.*.*telemetry',
    ];
    const caughtErrors: unknown[] = [];
    const t0 = performance.now();
    for (const evil of evilPatterns) {
      try { await searchSvc.searchDocuments(SPACE_ID, { query: evil, useRegex: true }); }
      catch (err: unknown) { caughtErrors.push(err); }
    }
    expect(performance.now() - t0).toBeLessThan(50);
    expect(caughtErrors).toHaveLength(evilPatterns.length);
    caughtErrors.forEach((err) => expect(err).toBeInstanceOf(BadRequestException));
    evilPatterns.forEach((evil) => expect(() => validateSafeRegex(evil)).toThrow());

    const snippetCase = redosCases.redosQueries.find((q) => q.id === 'redos-03-single-line-1mb-match-snippet')!;
    const res = await searchSvc.searchDocuments(SPACE_ID, { query: snippetCase.query, useRegex: true, fileIds: [docRows[0].id] });
    expect(res.totalMatches).toBeGreaterThanOrEqual(2);
    for (const m of res.results[0].matches) {
      expect(m.snippet.length).toBeLessThanOrEqual(snippetCase.maxAllowedSnippetChars ?? 500);
      expect(m.text.length).toBeLessThanOrEqual(snippetCase.maxAllowedSnippetChars ?? 500);
    }
    expect(Buffer.byteLength(JSON.stringify(res), 'utf8')).toBeLessThan(100 * 1024);

    const replaceRes = await searchSvc.replaceDocuments(SPACE_ID, { query: '\\subsection', replaceWith: '\\subsubsection', useRegex: false });
    expect(replaceRes.totalFilesAffected).toBeGreaterThan(100);
    expect(peakUpdates).toBeGreaterThan(1);
    expect(peakUpdates).toBeLessThanOrEqual(8);
  });

  it('generates canonical citekeys, auto-disambiguates (_b, _c) on concurrent colliding appends with zero lost entries, and never writes unlocked', async () => {
    expect(buildBibEntryFromInput({ title: 'The Attention Is All You Need Architecture', authors: ['Ashish Vaswani', 'Noam Shazeer'], year: 2017 }).key.value).toBe('vaswani2017attention');

    const bibDocId = deterministicUuid('doc-shared-references-bib');
    const { store, service: docstore } = createOccDocstore(SPACE_ID, { [bibDocId]: ['% Shared Lab Bibliography'] });
    const bibNode = fromPartial<PageNodeEntity>({
      id: deterministicUuid('node-references-bib'), docId: bibDocId, pageId: PAGE_ID,
      name: 'references.bib', path: '/references.bib', type: 'DOC', isDoc: () => true,
    });
    const structure = fromPartial<StructureService>({ getAllNodes: async () => [bibNode] });

    const observedLocks: string[] = [];
    let lockChain = Promise.resolve();
    const serializingLock = fromPartial<DistributedLockService>({
      withLock: async <T>(resource: string, _ttl: number, fn: (h: { heartbeat: () => Promise<boolean> }) => Promise<T>): Promise<T | null> => {
        observedLocks.push(resource);
        const run = lockChain.then(() => fn({ heartbeat: async () => true }));
        lockChain = run.then(() => undefined, () => undefined);
        return run;
      },
    });

    const parser = new BibtexParser();
    const repo = new CitationsRepository(structure, docstore, parser, undefined, undefined, serializingLock);
    const citationsSvc = new CitationsService(repo, parser);

    const outcomes = await Promise.all(
      [
        { title: 'Attention Is All You Need', doi: '10.48550/arXiv.1706.03762', pageArg: undefined },
        { title: 'Attention Over Sparse Graphs', doi: '10.1145/3097983.3098001', pageArg: PAGE_ID },
        { title: 'Attention in Medical Imaging', doi: '10.1038/s41591-017-001', pageArg: bibDocId },
        { title: 'Attention With Linear Memory', doi: '10.5555/linear.2017.04', pageArg: undefined },
      ].map((sub) => citationsSvc.upsertEntries(SPACE_ID, { entries: [{ title: sub.title, authors: ['Ashish Vaswani'], year: 2017, doi: sub.doi }] }, sub.pageArg)),
    );

    expect(new Set(observedLocks)).toEqual(new Set([`citation:bib:${SPACE_ID}:${PAGE_ID}:/references.bib`]));
    const parsedEntries = parser.parse(store.get(bibDocId)!.lines.join('\n'));
    expect(parsedEntries.map((e) => e.key.value)).toEqual(['vaswani2017attention', 'vaswani2017attention_b', 'vaswani2017attention_c', 'vaswani2017attention_d']);
    expect(outcomes.map((o) => o.entries[0].key)).toEqual(['vaswani2017attention', 'vaswani2017attention_b', 'vaswani2017attention_c', 'vaswani2017attention_d']);

    let nowFake = 1_000;
    jest.spyOn(Date, 'now').mockImplementation(() => (nowFake += 1_200));
    const wedgedRepo = new CitationsRepository(structure, docstore, parser, undefined, undefined, fromPartial<DistributedLockService>({ withLock: async () => null }));
    await expect(wedgedRepo.appendEntriesToBib(SPACE_ID, [buildBibEntryFromInput({ title: 'Blocked Paper', authors: ['Jane Doe'], year: 2026 })])).rejects.toThrow(BibConcurrencyConflictException);
  });
});
