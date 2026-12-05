import { Injectable, Optional } from '@nestjs/common';
import {
  normalizeProjectSpaceId,
  SingleFlightCoalescer,
} from '@/modules/library/core';
import { ItemQueryService } from '@/modules/library/catalog/services/item-query.service';
import { ItemFulltextService } from '@/modules/library/catalog/services/relations.service';
import { ReaderWriteBehindService } from '@/modules/library/catalog/services/reader-write-behind.service';
import { ItemDetail } from '@/modules/library/core/types/bibliographic.types';
import { normalizeRectCoordsToBoxes } from '@/modules/library/core/domain/annotation-coords.domain';

export interface ReaderBootstrapOptions {
  projectId?: string;
  attachmentId?: string;
}

/**
 * Document-Scoped BFF Bootstrap Service for the Reader Subsystem.
 *
 * Separated from `LibraryBootstrapService` (Workspace-Scoped) by request lifecycle:
 * - `LibraryBootstrapService`: Workspace-level collections, tags, savedSearches, counts, feeds.
 * - `ReaderBootstrapService`: Document-level item detail, active attachment, normalized annotations,
 *   fulltext document tree, explicit readingState, relations, notes, and scope permissions.
 */
@Injectable()
export class ReaderBootstrapService {
  private readonly singleFlight = new SingleFlightCoalescer();
  private static readonly BRANCH_DEADLINE_MS = 3_500;

  constructor(
    private readonly itemQueryService: ItemQueryService,
    @Optional() private readonly fulltextService?: ItemFulltextService,
    @Optional() private readonly writeBehind?: ReaderWriteBehindService,
  ) {}

  private withBranchDeadline<T>(promise: Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<undefined>((resolve) => {
      timer = setTimeout(
        () => resolve(undefined),
        ReaderBootstrapService.BRANCH_DEADLINE_MS,
      );
      if (typeof timer === 'object' && 'unref' in timer) {
        timer.unref();
      }
    });
    return Promise.race([promise.catch(() => undefined), timeout]).finally(
      () => {
        if (timer) clearTimeout(timer);
      },
    );
  }

  private normalizeReaderAnnotation(
    raw: Record<string, unknown>,
  ): Record<string, unknown> {
    const textVal =
      typeof raw.text === 'string'
        ? raw.text
        : typeof raw.quoteText === 'string'
          ? raw.quoteText
          : '';
    return {
      ...raw,
      text: textVal,
      quoteText: typeof raw.quoteText === 'string' ? raw.quoteText : textVal,
      rects: normalizeRectCoordsToBoxes(raw.rects ?? raw.rectCoords),
    };
  }

  async getReaderBootstrap(
    userId: string,
    itemId: string,
    options: ReaderBootstrapOptions = {},
    accessHint?: {
      role?: string;
      permissionOverrides?: Record<string, boolean> | null;
      effectivePermissions?: readonly string[];
    },
  ) {
    const validProjectId = normalizeProjectSpaceId(options.projectId);
    const requestedAttachmentId = options.attachmentId?.trim() || undefined;
    const flightKey = [
      'reader-bootstrap',
      validProjectId ? `proj:${validProjectId}` : `user:${userId}`,
      userId,
      itemId,
      requestedAttachmentId || 'primary',
    ].join(':');

    return this.singleFlight.execute(flightKey, async () => {
      const [rawItem, fulltextResult, accessContract, bufferedProgress] =
        await Promise.all([
          this.itemQueryService.getItem(userId, itemId, validProjectId),
          this.fulltextService?.getFulltext
            ? this.withBranchDeadline(
                this.fulltextService.getFulltext(
                  userId,
                  itemId,
                  validProjectId,
                  requestedAttachmentId,
                ),
              )
            : Promise.resolve(undefined),
          this.withBranchDeadline(
            this.itemQueryService.getPermissions(
              userId,
              validProjectId,
              accessHint,
            ),
          ),
          this.writeBehind?.getBufferedProgress
            ? this.withBranchDeadline(
                this.writeBehind.getBufferedProgress(userId, itemId),
              )
            : Promise.resolve(undefined),
        ]);

      if (!rawItem) {
        return null;
      }

      const itemRec: Record<string, unknown> = { ...rawItem };
      const rawAttachments = Array.isArray(itemRec.attachments)
        ? (itemRec.attachments as Array<Record<string, unknown>>)
        : [];

      const primaryFileObj =
        itemRec.primaryFile && typeof itemRec.primaryFile === 'object'
          ? (itemRec.primaryFile as Record<string, unknown>)
          : null;
      const primaryAttachmentId =
        typeof primaryFileObj?.attachmentId === 'string'
          ? primaryFileObj.attachmentId
          : null;

      const selectedRawAttachment =
        (requestedAttachmentId
          ? rawAttachments.find(
              (a) =>
                a?.id === requestedAttachmentId ||
                a?.attachmentId === requestedAttachmentId,
            )
          : undefined) ||
        (primaryAttachmentId
          ? rawAttachments.find(
              (a) =>
                a?.id === primaryAttachmentId ||
                a?.attachmentId === primaryAttachmentId,
            )
          : undefined) ||
        rawAttachments.find(
          (a) =>
            a?.attachmentType === 'primary_pdf' && Boolean(a?.fileId || a?.url),
        ) ||
        rawAttachments.find(
          (a) =>
            a?.mimeType === 'application/pdf' && Boolean(a?.fileId || a?.url),
        ) ||
        rawAttachments.find((a) => Boolean(a?.fileId || a?.url)) ||
        rawAttachments[0] ||
        null;

      // Only normalize annotations for the active attachment: O(|Ann_active|) instead of O(sum |Ann_a|).
      let selectedAttachment: Record<string, unknown> | null = null;
      const normalizedAttachments: Array<Record<string, unknown>> =
        rawAttachments.map((att) => {
          if (!att || typeof att !== 'object') return att;
          if (att !== selectedRawAttachment) return att;
          const rawAnns = Array.isArray(att.annotations)
            ? (att.annotations as Array<Record<string, unknown>>)
            : [];
          const normalized = {
            ...att,
            annotations: rawAnns.map((ann) =>
              this.normalizeReaderAnnotation(ann),
            ),
          };
          selectedAttachment = normalized;
          return normalized;
        });
      itemRec.attachments = normalizedAttachments;

      const resolvedAttachment =
        selectedAttachment as Record<string, unknown> | null;
      const activeAttachmentId =
        typeof resolvedAttachment?.id === 'string'
          ? resolvedAttachment.id
          : typeof resolvedAttachment?.attachmentId === 'string'
            ? resolvedAttachment.attachmentId
            : primaryAttachmentId;

      const annotations = Array.isArray(resolvedAttachment?.annotations)
        ? (resolvedAttachment.annotations as Array<Record<string, unknown>>)
        : [];

      const resolvedCurrentPage =
        typeof bufferedProgress?.currentPage === 'number'
          ? bufferedProgress.currentPage
          : typeof itemRec.currentPage === 'number'
            ? itemRec.currentPage
            : null;
      const readingState = {
        readStatus:
          typeof itemRec.readStatus === 'string'
            ? itemRec.readStatus
            : 'unread',
        isStarred: Boolean(itemRec.isStarred),
        rating: typeof itemRec.rating === 'number' ? itemRec.rating : 0,
        currentPage: resolvedCurrentPage,
        lastReadPage:
          typeof bufferedProgress?.currentPage === 'number'
            ? bufferedProgress.currentPage
            : typeof itemRec.lastReadPage === 'number'
              ? itemRec.lastReadPage
              : resolvedCurrentPage,
        scrollPosition:
          bufferedProgress?.scrollPosition !== undefined
            ? bufferedProgress.scrollPosition
            : (itemRec.scrollPosition ?? null),
        lastReadAt:
          typeof bufferedProgress?.lastReadAt === 'string'
            ? bufferedProgress.lastReadAt
            : typeof itemRec.lastReadAt === 'string'
              ? itemRec.lastReadAt
              : null,
        lastOpenedAt:
          typeof bufferedProgress?.lastOpenedAt === 'string'
            ? bufferedProgress.lastOpenedAt
            : typeof itemRec.lastOpenedAt === 'string'
              ? itemRec.lastOpenedAt
              : null,
      };
      itemRec.readingState = readingState;

      const relations = Array.isArray(itemRec.relations)
        ? (itemRec.relations as Array<Record<string, unknown>>)
        : [];
      const notes = Array.isArray(itemRec.notes)
        ? (itemRec.notes as Array<Record<string, unknown>>)
        : [];

      const degradedBranches: string[] = [];
      if (this.fulltextService?.getFulltext && fulltextResult === undefined) {
        degradedBranches.push('fulltext');
      }
      if (accessContract === undefined) {
        degradedBranches.push('permissions');
      }

      return {
        scope: validProjectId ? ('project' as const) : ('user' as const),
        spaceId: validProjectId ?? userId,
        ...(degradedBranches.length > 0
          ? { degraded: true, degradedBranches }
          : {}),
        item: itemRec as unknown as ItemDetail,
        activeAttachmentId: activeAttachmentId ?? null,
        annotations,
        fulltext: fulltextResult ?? null,
        readingState,
        relations,
        notes,
        ...(accessContract
          ? {
              role: accessContract.role,
              permissions: accessContract.permissions,
            }
          : {}),
      };
    });
  }
}
