import type * as Y from 'yjs';
import type { ExternalTextSyncPolicy } from '@/modules/pages/core/ports/live-collaboration.port';

export type WsAccessLevel = 'member' | 'read' | 'write' | 'none';

export interface CursorPosition {
  row: number;
  column: number;
  selection?: {
    anchor: { row: number; column: number };
    head: { row: number; column: number };
  } | null;
}

export interface UserPresence {
  userId: string;
  socketId: string;
  spaceId: string;
  name?: string | null;
  color?: string | null;
  avatar?: string | null;
  activeDocId?: string | null;
  cursor?: CursorPosition | null;
  lastHeartbeat: number;
}

export interface ClientSocketData {
  userId: string;
  name: string;
  color?: string;
  avatar?: string;
  spaceId?: string | null;
  pageId?: string;
  activeDocId?: string | null;
  authenticated: boolean;
}

export interface ActiveDocSession {
  doc: Y.Doc;
  yText: Y.Text;
  projectId: string;
  docId: string;
  flushTimeout?: NodeJS.Timeout;
  lastActiveAt: number;
  firstUnflushedAt?: number;
  currentVersion?: number;
  lastFlushedRev?: number;
  lastFlushedText?: string;
  approxEncodedBytes?: number;
}

export interface SyncMessageResult {
  reply?: Buffer | null;
  broadcastUpdate?: Buffer | null;
  msgType?: number;
}

export type YjsClusterRelayCommand =
  | {
      readonly type: 'yjs-update';
      readonly projectId: string;
      readonly docId: string;
      readonly updateBase64: string;
    }
  | {
      readonly type: 'external-text';
      readonly projectId: string;
      readonly docId: string;
      readonly text: string;
      readonly policy: ExternalTextSyncPolicy;
      readonly rev?: number;
      readonly version?: number;
    }
  | {
      readonly type: 'evict';
      readonly projectId: string;
      readonly docId: string;
    };

export type YjsClusterRelayMessage = YjsClusterRelayCommand & {
  readonly instanceId: string;
};

export function yjsDocKey(projectId: string, docId: string): string {
  return `${projectId}:${docId}`;
}
