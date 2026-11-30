import 'reflect-metadata';
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ArgumentsHost, ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromPartial } from '@total-typescript/shoehorn';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import type { Server, Socket } from 'socket.io';
import * as syncProtocol from 'y-protocols/sync';
import * as Y from 'yjs';
import { PrismaService } from '@/core';
import { PageDomainEventBus } from '@/modules/pages/core';
import type { DocstoreService } from '@/modules/pages/docstore/docstore.service';
import { DocModifiedError } from '@/modules/pages/docstore/domain/doc.errors';
import { LineArray } from '@/modules/pages/docstore/domain/line-array';
import { DocPatcher } from '@/modules/pages/review/adapters/doc-patcher.adapter';
import { TrackChange } from '@/modules/pages/review/domain/change.domain';
import { TextRange } from '@/modules/pages/review/domain/text-range.domain';
import { type AccessService, ROLE_PERMISSIONS, Role } from '@/modules/project/project/access';
import {
  PAGES_EVENTS,
  PAGES_ROOMS,
  RealtimeEventBus,
  WsAccessGuard,
  WsAllExceptionsFilter,
  type WsAuthService,
  type WsErrorPayload,
} from '@/modules/realtime';
import { RealtimeAccessService } from '@/modules/realtime/channels/pages/access';
import { AccessRevocationListener, LiveCollaborationAdapter } from '@/modules/realtime/channels/pages/bridge';
import { PagesGateway } from '@/modules/realtime/channels/pages/gateway';
import { RoomPresenceStore } from '@/modules/realtime/channels/pages/presence';
import { PagesSessionService } from '@/modules/realtime/channels/pages/session';
import type { ClientSocketData } from '@/modules/realtime/channels/pages/types';
import { YjsService } from '@/modules/realtime/channels/pages/yjs/engine';
import { YjsUpdateValidator } from '@/modules/realtime/channels/pages/yjs/sync';

const ORG_DATASET_ROOT = path.resolve(__dirname, '../../../../datasets/overleaf/15-org-longitudinal-and-realtime');
const describeIfDataset = fs.existsSync(ORG_DATASET_ROOT) ? describe : describe.skip;

interface CausalTxn { parents: number[]; agent: number; patches: Array<[number, number, string]> }
interface RosterMember { userId: string; name: string; role: 'owner' | 'coordinator' | 'contributor' | 'reviewer'; devices: Array<{ socketId: string }> }
interface OrgRosterDataset { organization: { spaceId: string; docs: Record<string, string> }; members: RosterMember[] }
interface HarnessSocket { socket: Socket; yDoc: Y.Doc; yText: Y.Text; events: Array<{ event: string; payload: unknown }> }

const readOrgText = (rel: string): string => fs.readFileSync(path.join(ORG_DATASET_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
const readOrgJson = <T>(rel: string): T => JSON.parse(readOrgText(rel)) as T;

const USER_UUIDS: Readonly<Record<string, string>> = {
  'usr-pi-tan': '10000000-0000-4000-8000-000000000001',
  'usr-lead-linh': '10000000-0000-4000-8000-000000000002',
  'usr-phd-minh': '10000000-0000-4000-8000-000000000003',
  'usr-phd-elena': '10000000-0000-4000-8000-000000000004',
  'usr-rev-david': '10000000-0000-4000-8000-000000000005',
  'usr-contractor-alex': '10000000-0000-4000-8000-000000000006',
};
const ROLE_MAP: Readonly<Record<RosterMember['role'], Role>> = {
  owner: Role.OWNER, coordinator: Role.COORDINATOR, contributor: Role.CONTRIBUTOR, reviewer: Role.REVIEWER,
};

function applySyncFrameToPeer(peerDoc: Y.Doc, frame: Uint8Array): Uint8Array {
  const decoder = decoding.createDecoder(frame);
  const replyEncoder = encoding.createEncoder();
  while (decoding.hasContent(decoder)) syncProtocol.readSyncMessage(decoder, replyEncoder, peerDoc, 'server');
  return encoding.toUint8Array(replyEncoder);
}
function createStep1Frame(doc: Y.Doc): Buffer {
  const enc = encoding.createEncoder();
  syncProtocol.writeSyncStep1(enc, doc);
  return Buffer.from(encoding.toUint8Array(enc));
}
function createUpdateFrame(update: Uint8Array): Buffer {
  const enc = encoding.createEncoder();
  syncProtocol.writeUpdate(enc, update);
  return Buffer.from(encoding.toUint8Array(enc));
}
function mutateAndEncodePeer(peer: HarnessSocket, fn: () => void): Buffer {
  let captured: Uint8Array | null = null;
  const onUpdate = (u: Uint8Array) => { captured = captured ? Y.mergeUpdates([captured, u]) : u; };
  peer.yDoc.on('update', onUpdate);
  peer.yDoc.transact(fn, peer.socket.id);
  peer.yDoc.off('update', onUpdate);
  return createUpdateFrame(captured ?? new Uint8Array());
}

function createInMemoryDocstore(spaceId: string, initialDocs: Record<string, string[]>) {
  const store = new Map<string, { lines: string[]; rev: number; version: number; deleted: boolean }>();
  for (const [docId, lines] of Object.entries(initialDocs)) store.set(docId, { lines: [...lines], rev: 1, version: 1, deleted: false });
  const readEntry = (docId: string) => store.get(docId) ?? { lines: [''], rev: 1, version: 1, deleted: false };
  const service = fromPartial<DocstoreService>({
    getDocById: async (docId: string) => {
      const e = store.get(docId);
      return e ? { id: docId, projectId: spaceId, ...e, lines: [...e.lines] } : null;
    },
    getDoc: async (_p: string, docId: string) => {
      const e = readEntry(docId);
      return { id: docId, projectId: spaceId, ...e, lines: [...e.lines] };
    },
    updateDoc: async (_p: string, docId: string, input: { lines: string[]; version?: number; expectedRev?: number }) => {
      const cur = readEntry(docId);
      if (input.expectedRev !== undefined && cur.rev !== input.expectedRev) throw new DocModifiedError(docId);
      const next = { lines: [...input.lines], rev: cur.rev + 1, version: input.version ?? cur.version + 1, deleted: false };
      store.set(docId, next);
      return { rev: next.rev, version: next.version, doc: { id: docId, projectId: spaceId, ...next, lines: [...next.lines] } };
    },
  });
  return { store, service };
}

function createInMemoryRoomServer() {
  const socketsById = new Map<string, HarnessSocket>();
  const rooms = new Map<string, Set<string>>();
  const emitTargets = (targetRooms: string[], excludedIds: Set<string>) => ({
    except: (id: string) => emitTargets(targetRooms, new Set([...excludedIds, id])),
    emit: (event: string, payload: unknown) => {
      const delivered = new Set<string>();
      for (const room of targetRooms) {
        for (const sid of rooms.get(room) ?? []) {
          if (excludedIds.has(sid) || delivered.has(sid)) continue;
          delivered.add(sid);
          const peer = socketsById.get(sid);
          if (!peer) continue;
          peer.events.push({ event, payload });
          if (event === PAGES_EVENTS.YJS_SYNC_UPDATE) {
            const syncData = (payload as { data?: Uint8Array }).data;
            if (syncData) applySyncFrameToPeer(peer.yDoc, syncData);
          }
        }
      }
    },
  });

  const server = fromPartial<Server>({
    sockets: { adapter: { rooms } },
    to: (room: string) => emitTargets([room], new Set()),
    in: (room: string) => ({
      fetchSockets: async () =>
        [...(rooms.get(room) ?? [])].map((sid) => socketsById.get(sid)?.socket).filter((s): s is Socket => Boolean(s)),
    }),
  });

  const connectClient = (socketId: string, userId: string, name: string, clientID: number): HarnessSocket => {
    const yDoc = new Y.Doc();
    yDoc.clientID = clientID;
    const yText = yDoc.getText('latex');
    const events: Array<{ event: string; payload: unknown }> = [];
    const data: ClientSocketData = { userId, name, spaceId: null, activeDocId: null, authenticated: true };
    const socket = fromPartial<Socket>({
      id: socketId,
      data,
      emit: (event: string, payload: unknown) => (events.push({ event, payload }), true),
      join: async (room: string | string[]) => {
        for (const r of Array.isArray(room) ? room : [room]) {
          const set = rooms.get(r) ?? new Set<string>();
          set.add(socketId);
          rooms.set(r, set);
        }
      },
      leave: async (room: string) => { rooms.get(room)?.delete(socketId); },
    });
    const hs: HarnessSocket = { socket, yDoc, yText, events };
    socketsById.set(socketId, hs);
    return hs;
  };
  return { server, rooms, connectClient };
}

describeIfDataset('Overleaf Organizational Longitudinal & Multi-Client Realtime Lifecycle', () => {
  const servicesToDestroy: YjsService[] = [];
  afterEach(async () => {
    while (servicesToDestroy.length > 0) await servicesToDestroy.pop()?.onModuleDestroy();
  });

  it.each([
    ['clownschool', '20000000-0000-4000-8000-000000000001'],
    ['friendsforever', '20000000-0000-4000-8000-000000000002'],
  ])('converges 3 concurrent Y.Doc peers over 2,500 causal CRDT DAG txns (%s)', async (streamName, docId) => {
    const spaceId = '11111111-2222-4333-8444-555555555555';
    const { sampleWindow2500Txns: txns } = readOrgJson<{ sampleWindow2500Txns: CausalTxn[] }>(
      `org-04-concurrent-crdt-streams/${streamName}-concurrent-window-2500.json`,
    );
    const expectedFinalDoc = readOrgText(`org-04-concurrent-crdt-streams/${streamName}-expected-final.txt`);
    expect(txns).toHaveLength(2500);

    const { store, service: docstore } = createInMemoryDocstore(spaceId, { [docId]: [''] });
    const yjs = new YjsService(undefined, docstore, new YjsUpdateValidator());
    servicesToDestroy.push(yjs);

    const peers = [0, 1, 2].map((idx) => {
      const d = new Y.Doc();
      d.clientID = 100 + idx;
      d.getText('latex');
      return d;
    });
    const applied = [new Set<number>(), new Set<number>(), new Set<number>()];
    const ancestors: number[][] = new Array(txns.length);
    const txUpdates: Uint8Array[] = new Array(txns.length);
    const pendingBatches: Uint8Array[][] = [[], [], []];
    let netExpectedChars = 0;

    for (let i = 0; i < txns.length; i++) {
      const ancSet = new Set<number>();
      for (const p of txns[i].parents) {
        ancSet.add(p);
        for (const t of ancestors[p]) ancSet.add(t);
      }
      ancestors[i] = [...ancSet].sort((a, b) => a - b);
      const agent = txns[i].agent;
      for (const anc of ancestors[i]) {
        if (!applied[agent].has(anc)) {
          Y.applyUpdate(peers[agent], txUpdates[anc], 'dag-parent');
          applied[agent].add(anc);
        }
      }

      let captured: Uint8Array | null = null;
      const onUpd = (u: Uint8Array) => { captured = captured ? Y.mergeUpdates([captured, u]) : u; };
      peers[agent].on('update', onUpd);
      peers[agent].transact(() => {
        const yText = peers[agent].getText('latex');
        for (const [pos, delLen, insText] of txns[i].patches) {
          if (delLen > 0) { yText.delete(pos, delLen); netExpectedChars -= delLen; }
          if (insText.length > 0) { yText.insert(pos, insText); netExpectedChars += insText.length; }
        }
      }, `agent-${agent}`);
      peers[agent].off('update', onUpd);

      const finalUpdate = captured ?? new Uint8Array();
      txUpdates[i] = finalUpdate;
      applied[agent].add(i);
      if (finalUpdate.byteLength > 0) pendingBatches[agent].push(finalUpdate);

      if ((i + 1) % 250 === 0 || i === txns.length - 1) {
        for (const a of [0, 1, 2]) {
          if (pendingBatches[a].length === 0) continue;
          const batch = Y.mergeUpdates(pendingBatches[a]);
          pendingBatches[a] = [];
          const frame = await yjs.handleSyncUpdate(spaceId, docId, createUpdateFrame(batch), `peer-${a}`);
          expect(frame.byteLength).toBeGreaterThan(0);
        }
      }
    }

    for (const a of [0, 1, 2]) {
      const reply = await yjs.handleSyncStep1(spaceId, docId, createStep1Frame(peers[a]));
      const step2 = applySyncFrameToPeer(peers[a], reply);
      if (step2.byteLength > 0) await yjs.handleSyncStep2(spaceId, docId, step2, `peer-${a}`);
    }

    await yjs.flushDoc(spaceId, docId);
    const serverText = (await yjs.getOrCreateDoc(spaceId, docId)).yText.toString();
    expect(serverText).toHaveLength(netExpectedChars);
    for (const peer of peers) expect(peer.getText('latex').toString()).toBe(serverText);
    expect(store.get(docId)?.lines.join('\n')).toBe(serverText);
    expect(expectedFinalDoc.slice(0, 24)).toBe(serverText.slice(0, 24));
  });

  it('enforces 6-member / 4-role lab RBAC, SyncStep2 fan-out, OCC 3-way merge, shifted concurrent Track Changes, and live revocation', async () => {
    const roster = readOrgJson<OrgRosterDataset>('org-05-enterprise-rd-lifecycle/organization-roster-and-rbac.json');
    const timeline = readOrgJson<{ phases: unknown[] }>('org-05-enterprise-rd-lifecycle/longitudinal-5-phase-timeline.json');
    expect(roster.members).toHaveLength(6);
    expect(timeline.phases).toHaveLength(5);

    const spaceId = roster.organization.spaceId;
    const methodDocId = roster.organization.docs.methodTex;
    const initialLines = Array.from({ length: 22 }, (_, i) =>
      i === 5 ? '\\emph{draft Lipschitz bound} in baseline proof.' : `% Section line ${i}`,
    );
    const { store, service: docstore } = createInMemoryDocstore(spaceId, { [methodDocId]: initialLines });
    const roleByUuid = new Map<string, Role | null>(roster.members.map((m) => [USER_UUIDS[m.userId], ROLE_MAP[m.role]]));

    const realtimeAccess = new RealtimeAccessService(
      fromPartial<AccessService>({
        getMemberAccessContext: async (_projId: string, userId: string) => {
          const role = roleByUuid.get(userId) ?? null;
          return role ? { role, effectivePermissions: [...ROLE_PERMISSIONS[role]] } : null;
        },
      }),
      fromPartial<PrismaService>({}), undefined, docstore,
    );
    const guard = new WsAccessGuard(new Reflector(), realtimeAccess);
    const filter = new WsAllExceptionsFilter();
    const roomStore = new RoomPresenceStore();
    const yjs = new YjsService(undefined, docstore, new YjsUpdateValidator());
    servicesToDestroy.push(yjs);

    const gateway = new PagesGateway(new PagesSessionService(roomStore, realtimeAccess, yjs), fromPartial<WsAuthService>({}), yjs);
    const { server, rooms, connectClient } = createInMemoryRoomServer();
    gateway.server = server;
    yjs.setServer(server);

    const liveCollab = new LiveCollaborationAdapter(yjs, roomStore, gateway);
    const docPatcher = new DocPatcher(docstore, undefined, undefined, liveCollab, new PageDomainEventBus(liveCollab));
    const realtimeBus = new RealtimeEventBus();
    const revocationListener = new AccessRevocationListener(realtimeAccess, gateway, roomStore, yjs, realtimeBus);
    revocationListener.onModuleInit();

    const dispatchWs = async <TPayload, TRes>(
      handlerName: keyof PagesGateway, peer: HarnessSocket, payload: TPayload, ackFn?: (res: TRes | WsErrorPayload) => void,
    ): Promise<TRes | WsErrorPayload> => {
      const handler = gateway[handlerName] as (c: Socket, p: TPayload) => Promise<TRes>;
      const wsArgs = ackFn ? [peer.socket, payload, ackFn, String(handlerName)] : [peer.socket, payload, String(handlerName)];
      const execCtx = fromPartial<ExecutionContext>({
        getClass: () => PagesGateway, getHandler: () => gateway[handlerName], getArgs: () => wsArgs,
        switchToWs: () => ({ getClient: () => peer.socket, getData: () => payload }),
      });
      try {
        await guard.canActivate(execCtx);
        const res = await handler.call(gateway, peer.socket, payload);
        ackFn?.(res);
        return res;
      } catch (err: unknown) {
        filter.catch(err, execCtx as ArgumentsHost);
        return { success: false, error: err instanceof Error ? err.message : String(err), code: 'ROLE_INSUFFICIENT', retryable: false };
      }
    };

    const sockets = new Map<string, HarnessSocket>();
    let clientSeq = 1;
    for (const m of roster.members) {
      for (const dev of m.devices) {
        const hs = connectClient(dev.socketId, USER_UUIDS[m.userId], m.name, clientSeq++);
        sockets.set(dev.socketId, hs);
        expect(await dispatchWs('handleJoinProject', hs, { spaceId })).toMatchObject({ success: true });
        expect(await dispatchWs('handleJoinDoc', hs, { spaceId, docId: methodDocId })).toMatchObject({ success: true });
        const step1 = (await dispatchWs('handleSyncStep1', hs, { spaceId, docId: methodDocId, data: createStep1Frame(hs.yDoc) })) as { success: boolean; data: Buffer };
        applySyncFrameToPeer(hs.yDoc, step1.data);
      }
    }
    expect(sockets.size).toBe(7);

    const [tan, linhLeader, linhLaptop, minh, elena, david, alex] = [
      sockets.get('sock-tan-mac')!, sockets.get('sock-linh-desk-leader')!, sockets.get('sock-linh-laptop')!,
      sockets.get('sock-minh-thinkpad')!, sockets.get('sock-elena-ws')!, sockets.get('sock-david-ipad')!, sockets.get('sock-alex-ext')!,
    ];

    for (const [peer, snippet] of [[tan, '% PI-Tan header\n'], [linhLeader, '% Linh macro\n'], [minh, '% Minh lemma\n'], [elena, '% Elena setup\n']] as const) {
      await dispatchWs('handleSyncUpdate', peer, { spaceId, docId: methodDocId, data: mutateAndEncodePeer(peer, () => peer.yText.insert(0, snippet)) });
    }
    expect(await dispatchWs('handleCursorUpdate', david, { spaceId, docId: methodDocId, cursor: { row: 3, column: 4 } })).toMatchObject({ success: true });
    expect(tan.events.some((e) => e.event === PAGES_EVENTS.DOC_CURSOR)).toBe(true);
    expect(linhLaptop.yText.toString()).toBe(tan.yText.toString());

    const serverSession = await yjs.getOrCreateDoc(spaceId, methodDocId);
    const beforeDavidText = serverSession.yText.toString();
    const rogueDoc = new Y.Doc();
    rogueDoc.getText('latex').insert(0, 'UNAUTHORIZED');
    const davidAck = jest.fn<void, [unknown]>();
    await dispatchWs('handleSyncUpdate', david, { spaceId, docId: methodDocId, data: createUpdateFrame(Y.encodeStateAsUpdate(rogueDoc)) }, davidAck);
    expect(davidAck).toHaveBeenCalledWith({
      success: false, error: expect.stringContaining('read-only'), code: 'ROLE_INSUFFICIENT', retryable: false,
    });
    expect(serverSession.yText.toString()).toBe(beforeDavidText);

    const svBeforeMinhOffline = Y.encodeStateVector(serverSession.doc);
    minh.yDoc.transact(() => minh.yText.insert(0, '\\newtheorem{proposition}{Proposition}\n'), 'offline');
    const step2Enc = encoding.createEncoder();
    syncProtocol.writeSyncStep2(step2Enc, minh.yDoc, svBeforeMinhOffline);
    expect(await dispatchWs('handleSyncStep2', minh, { spaceId, docId: methodDocId, data: Buffer.from(encoding.toUint8Array(step2Enc)) })).toEqual({ success: true });
    for (const peer of [tan, linhLeader, linhLaptop, elena, david]) {
      expect(peer.yText.toString()).toContain('\\newtheorem{proposition}{Proposition}');
    }

    await yjs.flushDoc(spaceId, methodDocId);
    const snap = store.get(methodDocId)!;
    const minhLines = [...snap.lines];
    minhLines[0] = `${minhLines[0]} % Updated Theorem 3.2 proof bound.`;
    await docstore.updateDoc(spaceId, methodDocId, { lines: minhLines, version: snap.version + 1, expectedRev: snap.rev });
    await dispatchWs('handleSyncUpdate', elena, {
      spaceId, docId: methodDocId,
      data: mutateAndEncodePeer(elena, () => elena.yText.insert(elena.yText.length, '\n% Added A100 throughput row: 6.1 ms.')),
    });
    await yjs.flushDoc(spaceId, methodDocId);
    const occMerged = store.get(methodDocId)!.lines.join('\n');
    expect(occMerged).toContain('Updated Theorem 3.2 proof bound.');
    expect(occMerged).toContain('Added A100 throughput row: 6.1 ms.');

    const relInsertAnchor = Y.encodeRelativePosition(
      Y.createRelativePositionFromTypeIndex(serverSession.yText, serverSession.yText.toString().indexOf('in baseline proof.')),
    );
    await dispatchWs('handleSyncUpdate', tan, {
      spaceId, docId: methodDocId,
      data: mutateAndEncodePeer(tan, () => tan.yText.insert(0, `${Array.from({ length: 20 }, (_, i) => `% Shift ${i}`).join('\n')}\n`)),
    });
    await yjs.flushDoc(spaceId, methodDocId);

    const staleDeleteSuggestion = TrackChange.create({
      spaceId, docId: methodDocId, type: 'delete', text: '\\emph{draft Lipschitz bound}',
      range: TextRange.create({ startLine: 5, startCol: 0, endLine: 5, endCol: 28 }),
    });
    const relAnchoredInsert = TrackChange.create({
      spaceId, docId: methodDocId, type: 'insert', text: 'verified ',
      range: TextRange.create({ startLine: 5, startCol: 0, endLine: 5, endCol: 0 }), anchorStart: relInsertAnchor,
    });

    const origUpdate = docstore.updateDoc.bind(docstore);
    let injectedConcurrent = false;
    jest.spyOn(docstore, 'updateDoc').mockImplementationOnce(async (pId, dId, input) => {
      if (!injectedConcurrent) {
        injectedConcurrent = true;
        const concFrame = mutateAndEncodePeer(elena, () => elena.yText.insert(elena.yText.length, '\n% Concurrent Elena keystroke during TrackChange accept'));
        await dispatchWs('handleSyncUpdate', elena, { spaceId, docId: methodDocId, data: concFrame });
      }
      return origUpdate(pId, dId, input);
    });

    await docPatcher.applyChange(spaceId, methodDocId, staleDeleteSuggestion);
    await yjs.flushDoc(spaceId, methodDocId);
    await docPatcher.applyChange(spaceId, methodDocId, relAnchoredInsert);
    await yjs.flushDoc(spaceId, methodDocId);

    const postPatchText = serverSession.yText.toString();
    expect(postPatchText).not.toContain('\\emph{draft Lipschitz bound}');
    expect(postPatchText).toContain('verified in baseline proof.');
    expect(postPatchText).toContain('% Concurrent Elena keystroke during TrackChange accept');
    expect(store.get(methodDocId)!.lines.join('\n')).toBe(postPatchText);

    roleByUuid.set(USER_UUIDS['usr-contractor-alex'], Role.REVIEWER);
    await realtimeBus.publish({ type: 'member:updated', projectId: spaceId, userId: USER_UUIDS['usr-contractor-alex'], role: 'reviewer' });
    expect(alex.events).toContainEqual({
      event: PAGES_EVENTS.ACCESS_UPDATED, payload: expect.objectContaining({ spaceId, role: 'reviewer', canWrite: false }),
    });
    const alexAck = jest.fn<void, [unknown]>();
    await dispatchWs('handleSyncUpdate', alex, { spaceId, docId: methodDocId, data: createUpdateFrame(Y.encodeStateAsUpdate(rogueDoc)) }, alexAck);
    expect(alexAck).toHaveBeenCalledWith(expect.objectContaining({ success: false, code: 'ROLE_INSUFFICIENT', retryable: false }));

    roleByUuid.set(USER_UUIDS['usr-contractor-alex'], null);
    await realtimeBus.publish({ type: 'member:removed', projectId: spaceId, userId: USER_UUIDS['usr-contractor-alex'] });
    expect(alex.events).toContainEqual({ event: PAGES_EVENTS.ACCESS_REVOKED, payload: { spaceId } });
    expect(rooms.get(PAGES_ROOMS.doc(spaceId, methodDocId))?.has(alex.socket.id)).toBe(false);
    expect((alex.socket.data as ClientSocketData).spaceId).toBeNull();
    revocationListener.onModuleDestroy();
  });

  it('streams longitudinal versions (1706.03762 v1->v7, MIT xv6 chapters, HoTT 1,446-commit consortium) with surviving cursors', async () => {
    const spaceId = '11111111-2222-4333-8444-555555555555';
    const tfDocId = '30000000-0000-4000-8000-000000000001';
    const fsDocId = '30000000-0000-4000-8000-000000000002';

    const tfVersions = ['v1', 'v3', 'v5', 'v7'].map((v) =>
      readOrgText(`org-01-ai-research-lab/transformer-1706.03762/1706.03762${v}/ms.tex`),
    );
    const mitLog = readOrgJson<{ chapterTimelines: Record<string, Array<{ savedAs: string }>> }>('org-02-mit-systems-group/org-git-activity-log.json');
    const fsRevs = mitLog.chapterTimelines['fs.tex'].map((r) => readOrgText(`org-02-mit-systems-group/${r.savedAs}`));
    const hottLog = readOrgJson<{ totalCommitsSampled: number; distinctAuthorsCount: number }>('org-03-hott-math-consortium/org-git-activity-log.json');
    expect(hottLog.totalCommitsSampled).toBe(1446);
    expect(hottLog.distinctAuthorsCount).toBe(125);

    const { store, service: docstore } = createInMemoryDocstore(spaceId, {
      [tfDocId]: LineArray.textToLines(tfVersions[0]), [fsDocId]: LineArray.textToLines(fsRevs[0]),
    });
    const yjs = new YjsService(undefined, docstore, new YjsUpdateValidator());
    servicesToDestroy.push(yjs);
    const roomStore = new RoomPresenceStore();
    const { server, connectClient } = createInMemoryRoomServer();
    const gateway = new PagesGateway(
      new PagesSessionService(roomStore, new RealtimeAccessService(fromPartial<AccessService>({}), fromPartial<PrismaService>({})), yjs),
      fromPartial<WsAuthService>({}), yjs,
    );
    gateway.server = server;
    yjs.setServer(server);
    const liveCollab = new LiveCollaborationAdapter(yjs, roomStore, gateway);

    const tfSession = await yjs.getOrCreateDoc(spaceId, tfDocId);
    const peerTf = connectClient('sock-tf', USER_UUIDS['usr-pi-tan'], 'Tan', 91);
    await peerTf.socket.join(PAGES_ROOMS.doc(spaceId, tfDocId));
    applySyncFrameToPeer(peerTf.yDoc, await yjs.handleSyncStep1(spaceId, tfDocId, createStep1Frame(peerTf.yDoc)));

    const relTitle = Y.createRelativePositionFromTypeIndex(tfSession.yText, tfSession.yText.toString().indexOf('Attention Is All You Need'));
    const relEnd = Y.createRelativePositionFromTypeIndex(tfSession.yText, tfSession.yText.toString().lastIndexOf('\\end{document}'));

    for (let i = 1; i < tfVersions.length; i++) {
      await docstore.updateDoc(spaceId, tfDocId, { lines: LineArray.textToLines(tfVersions[i]), version: i + 1, expectedRev: store.get(tfDocId)!.rev });
      expect(await liveCollab.applyExternalText(spaceId, tfDocId, tfVersions[i], { mode: 'overwrite', reason: 'git-sync' })).toBe(true);
      expect(tfSession.yText.toString()).toBe(tfVersions[i]);
      expect(peerTf.yText.toString()).toBe(tfVersions[i]);
      const absTitle = Y.createAbsolutePositionFromRelativePosition(relTitle, tfSession.doc);
      const absEnd = Y.createAbsolutePositionFromRelativePosition(relEnd, tfSession.doc);
      expect(tfSession.yText.toString().slice(absTitle!.index, absTitle!.index + 25)).toBe('Attention Is All You Need');
      expect(tfSession.yText.toString().slice(absEnd!.index, absEnd!.index + 14)).toBe('\\end{document}');
    }

    const fsSession = await yjs.getOrCreateDoc(spaceId, fsDocId);
    const fsAnchor = Y.createRelativePositionFromTypeIndex(fsSession.yText, 120);
    for (let i = 1; i < fsRevs.length; i++) {
      await docstore.updateDoc(spaceId, fsDocId, { lines: LineArray.textToLines(fsRevs[i]), version: i + 1, expectedRev: store.get(fsDocId)!.rev });
      expect(await liveCollab.applyExternalText(spaceId, fsDocId, fsRevs[i], { mode: 'overwrite', reason: 'git-sync' })).toBe(true);
      expect(fsSession.yText.toString()).toBe(fsRevs[i]);
      const absFs = Y.createAbsolutePositionFromRelativePosition(fsAnchor, fsSession.doc);
      expect(absFs!.index).toBeGreaterThanOrEqual(0);
      expect(absFs!.index).toBeLessThanOrEqual(fsRevs[i].length);
    }
  });

  it('resolves cold Redis RelativePositions, heals cluster relay 3-way merges without rev=-1, rethrows Gateway RealtimeException, and relocates cold replace pairs', async () => {
    const spaceId = '11111111-2222-4333-8444-555555555555';
    const docId = '40000000-0000-4000-8000-000000000001';
    const redisBuffers = new Map<string, Buffer>();
    const redisMeta = new Map<string, { rev: number }>();
    const redisMock = {
      isReady: () => true,
      getBuffer: async (k: string) => redisBuffers.get(k) ?? null,
      setBuffer: async (k: string, buf: Buffer) => { redisBuffers.set(k, buf); },
      get: async <T>(k: string) => (redisMeta.get(k) as T | undefined) ?? null,
      set: async (k: string, val: { rev: number }) => { redisMeta.set(k, val); },
      del: async (k: string) => { redisBuffers.delete(k); redisMeta.delete(k); },
    };
    const { store, service: docstore } = createInMemoryDocstore(spaceId, {
      [docId]: ['% line 0', 'alpha old_term omega', '% line 2'],
    });
    const yjs = new YjsService(fromPartial(redisMock), docstore, new YjsUpdateValidator());
    servicesToDestroy.push(yjs);
    const roomStore = new RoomPresenceStore();
    const gateway = new PagesGateway(
      new PagesSessionService(roomStore, new RealtimeAccessService(fromPartial<AccessService>({}), fromPartial<PrismaService>({})), yjs),
      fromPartial<WsAuthService>({}), yjs,
    );
    await expect(gateway.handleSyncUpdate(fromPartial<Socket>({ id: 's1' }), { spaceId, docId, data: 'invalid-non-binary' as never }))
      .rejects.toMatchObject({ code: 'VALIDATION_FAILED', retryable: false });

    const liveCollab = new LiveCollaborationAdapter(yjs, roomStore, gateway);
    const docPatcher = new DocPatcher(docstore, undefined, undefined, liveCollab, new PageDomainEventBus(liveCollab));
    const active = await yjs.getOrCreateDoc(spaceId, docId);
    const anchorBytes = Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(active.yText, active.yText.toString().indexOf('omega')));
    active.doc.transact(() => active.yText.insert(0, '% shifted header\n'), 'sock-1');
    await yjs.evictDoc(spaceId, docId);
    expect(yjs.isActive(spaceId, docId)).toBe(false);
    expect(await liveCollab.resolveRelativeRange(spaceId, docId, anchorBytes)).toEqual({ startLine: 2, startCol: 15, endLine: 2, endCol: 15 });
    expect(yjs.isActive(spaceId, docId)).toBe(false);

    const peerSession = await yjs.getOrCreateDoc(spaceId, docId);
    const baseBeforePeer = peerSession.yText.toString();
    peerSession.doc.transact(() => peerSession.yText.insert(peerSession.yText.length, '\n% local peer tail'), 'sock-2');
    yjs.handleClusterRelayMessage({
      instanceId: 'remote-node', type: 'external-text', projectId: spaceId, docId,
      text: baseBeforePeer.replace('% line 0', '% remote REST header'),
      policy: { mode: 'rebase', baseText: baseBeforePeer }, rev: store.get(docId)!.rev,
    });
    expect(peerSession.yText.toString()).toContain('% remote REST header');
    expect(peerSession.yText.toString()).toContain('% local peer tail');
    expect(peerSession.flushTimeout).toBeDefined();
    expect(redisMeta.get(`page:crdt:meta:${spaceId}:${docId}`)?.rev).toBeGreaterThanOrEqual(1);

    await yjs.evictDoc(spaceId, docId, { skipFlush: true });
    store.set(docId, { lines: ['% p1', '% p2', '% p3', 'alpha old_term omega'], rev: 5, version: 5, deleted: false });
    const groupId = '90000000-0000-4000-8000-000000000099';
    const coldOrphanAnchor = new Uint8Array([1, 9, 9, 9]);
    await docPatcher.applyBatch(spaceId, docId, [
      TrackChange.create({ spaceId, docId, groupId, type: 'insert', text: 'new_term', anchorStart: coldOrphanAnchor, range: TextRange.create({ startLine: 1, startCol: 6, endLine: 1, endCol: 6 }) }),
      TrackChange.create({ spaceId, docId, groupId, type: 'delete', text: 'old_term', anchorStart: coldOrphanAnchor, range: TextRange.create({ startLine: 1, startCol: 6, endLine: 1, endCol: 14 }) }),
    ], true);
    expect(store.get(docId)!.lines).toEqual(['% p1', '% p2', '% p3', 'alpha new_term omega']);
  });
});
