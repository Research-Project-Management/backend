import { Injectable } from '@nestjs/common';
import {
  type ExternalTextSyncPolicy,
  LiveCollaborationPort,
  type LivePresenceUser,
  type RelativeRangeBatchItem,
  type ResolvedLineColRange,
  type ResolvedRelativeRange,
} from '@/modules/pages/core/ports/live-collaboration.port';
import { RealtimeControlClient } from './client';

@Injectable()
export class RemoteLiveCollaborationAdapter extends LiveCollaborationPort {
  constructor(private readonly client: RealtimeControlClient) {
    super();
  }

  public async applyExternalText(
    projectId: string,
    docId: string,
    text: string,
    policy: ExternalTextSyncPolicy,
  ): Promise<boolean> {
    return await this.client.applyExternalText(projectId, docId, text, policy);
  }

  public async resolveRelativeRange(
    projectId: string,
    docId: string,
    anchorStart: Uint8Array,
    anchorEnd?: Uint8Array | null,
    targetText?: string,
  ): Promise<ResolvedRelativeRange | null> {
    return await this.client.resolveRelativeRange(
      projectId,
      docId,
      anchorStart,
      anchorEnd,
      targetText,
    );
  }

  public override async resolveRelativeRangesBatch(
    projectId: string,
    docId: string,
    items: ReadonlyArray<RelativeRangeBatchItem>,
    targetText?: string,
  ): Promise<Map<string, ResolvedLineColRange>> {
    return await this.client.resolveRelativeRangesBatch(
      projectId,
      docId,
      items,
      targetText,
    );
  }

  public async getPresence(
    projectId: string,
    docId: string | null,
  ): Promise<LivePresenceUser[]> {
    return await this.client.getPresence(projectId, docId);
  }

  public async flushDocs(
    projectId: string,
    docIds: string[],
  ): Promise<string[]> {
    return await this.client.flushDocs(projectId, docIds);
  }

  public async evictDoc(projectId: string, docId: string): Promise<void> {
    await this.client.evictDoc(projectId, docId);
  }
}
