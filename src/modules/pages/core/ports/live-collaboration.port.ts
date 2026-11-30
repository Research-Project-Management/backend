/**
 * modules/pages/core/ports/live-collaboration.port.ts
 *
 * Shared Kernel contract through which Docstore and Pages modules
 * interact with the live real-time collaboration layer (Yjs sessions + socket presence).
 */

export interface LivePresenceUser {
  id: string;
  userId: string;
  name: string;
  color: string;
  avatar: string | null;
  fileId: string | null;
  cursor: Record<string, unknown> | null;
  lastSeen: number;
}

export type ExternalTextOverwriteReason =
  | 'history-restore'
  | 'template-hydration'
  | 'git-sync'
  | 'integration-sync'
  | 'rest-force';

export type ExternalTextSyncPolicy =
  | { readonly mode: 'rebase'; readonly baseText: string }
  | { readonly mode: 'overwrite'; readonly reason: ExternalTextOverwriteReason };

export type ApplyExternalTextOptions = ExternalTextSyncPolicy;

export interface ResolvedRelativeRange {
  startLine: number;
  startCol: number;
  endLine: number;
  endCol: number;
}

export type ResolvedLineColRange = ResolvedRelativeRange;

export interface RelativeRangeBatchItem {
  readonly id: string;
  readonly startAnchorBase64: string;
  readonly endAnchorBase64?: string | null;
  readonly anchorStart?: Uint8Array | null;
  readonly anchorEnd?: Uint8Array | null;
}

function decodeBatchAnchorBytes(
  direct: Uint8Array | null | undefined,
  base64: string | null | undefined,
): Uint8Array | null {
  if (direct && direct.byteLength > 0) return direct;
  if (!base64 || base64.length === 0) return null;
  return new Uint8Array(Buffer.from(base64, 'base64'));
}

export abstract class LiveCollaborationPort {
  public readonly isNoop?: boolean;

  /**
   * Pushes externally-written full text into the live Y.Doc session (if one is
   * open) according to an explicit rebase/overwrite policy and broadcasts the
   * CRDT update to connected peers.
   * @returns true when a live session existed and was updated.
   */
  abstract applyExternalText(
    projectId: string,
    docId: string,
    text: string,
    policy: ExternalTextSyncPolicy,
  ): Promise<boolean>;

  /**
   * Resolves Yjs RelativePosition anchor bytes against an active live Y.Doc session
   * (or cold Redis CRDT snapshot), returning 0-based line/column coordinates or null.
   */
  abstract resolveRelativeRange(
    projectId: string,
    docId: string,
    anchorStart: Uint8Array,
    anchorEnd?: Uint8Array | null,
    targetText?: string,
  ): Promise<ResolvedRelativeRange | null>;

  /**
   * Resolves a batch of K Yjs RelativePosition anchor pairs against a single hydrated
   * Y.Doc snapshot, single Myers diff pass, and single `LineOffsetsIndex` in O(B + N*D + K log L).
   */
  async resolveRelativeRangesBatch(
    projectId: string,
    docId: string,
    items: ReadonlyArray<RelativeRangeBatchItem>,
    targetText?: string,
  ): Promise<Map<string, ResolvedLineColRange>> {
    const out = new Map<string, ResolvedLineColRange>();
    for (const item of items) {
      const startBytes = decodeBatchAnchorBytes(
        item.anchorStart,
        item.startAnchorBase64,
      );
      if (!startBytes || startBytes.byteLength === 0) continue;
      const endBytes = decodeBatchAnchorBytes(
        item.anchorEnd,
        item.endAnchorBase64,
      );
      const resolved = await this.resolveRelativeRange(
        projectId,
        docId,
        startBytes,
        endBytes,
        targetText,
      );
      if (resolved) {
        out.set(item.id, resolved);
      }
    }
    return out;
  }

  /** Users connected over WebSocket to the document (or the whole project if docId is null). */
  abstract getPresence(
    projectId: string,
    docId: string | null,
  ): Promise<LivePresenceUser[]>;

  /**
   * Flushes in-memory live sessions for the given docs to Docstore.
   * @returns ids of docs that had an active live session and were flushed.
   */
  abstract flushDocs(projectId: string, docIds: string[]): Promise<string[]>;

  /**
   * Flushes a single in-memory live session for the given doc to Docstore.
   */
  flushDoc(projectId: string, docId: string): Promise<string[]> {
    return this.flushDocs(projectId, [docId]);
  }

  /**
   * Immediately terminates any active in-memory Yjs session for a deleted document,
   * cancelling pending debounce timers so deleted documents are never re-flushed to Postgres.
   */
  abstract evictDoc(projectId: string, docId: string): Promise<void>;
}

/**
 * Null Object Pattern implementation of `LiveCollaborationPort`.
 * Safely absorbs live collaboration calls when the WebSocket gateway is not mounted
 * (e.g. CLI tools, isolated unit tests, or background workers).
 */
export class NoopLiveCollaborationAdapter extends LiveCollaborationPort {
  public readonly isNoop = true;

  public async applyExternalText(
    _projectId: string,
    _docId: string,
    _text: string,
    _policy: ExternalTextSyncPolicy,
  ): Promise<boolean> {
    return false;
  }

  public async resolveRelativeRange(
    _projectId: string,
    _docId: string,
    _anchorStart: Uint8Array,
    _anchorEnd?: Uint8Array | null,
    _targetText?: string,
  ): Promise<ResolvedRelativeRange | null> {
    return null;
  }

  public override async resolveRelativeRangesBatch(
    _projectId: string,
    _docId: string,
    _items: ReadonlyArray<RelativeRangeBatchItem>,
    _targetText?: string,
  ): Promise<Map<string, ResolvedLineColRange>> {
    return new Map();
  }

  public async getPresence(
    _projectId: string,
    _docId: string | null,
  ): Promise<LivePresenceUser[]> {
    return [];
  }

  public async flushDocs(
    _projectId: string,
    _docIds: string[],
  ): Promise<string[]> {
    return [];
  }

  public async evictDoc(_projectId: string, _docId: string): Promise<void> {
    return;
  }
}

export const NOOP_LIVE_COLLABORATION = new NoopLiveCollaborationAdapter();

export const LIVE_COLLABORATION_PORT = LiveCollaborationPort;
