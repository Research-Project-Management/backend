import { Injectable, Optional } from '@nestjs/common';
import {
  normalizeSpaceId,
  SingleFlightCoalescer,
} from '@/modules/library/core';
import { ItemQueryService } from '@/modules/library/catalog/services/item-query.service';
import { ItemFulltextService } from '@/modules/library/catalog/services/relations.service';
import { ReaderWriteBehindService } from '@/modules/library/catalog/services/reader-write-behind.service';
import { ItemDetail } from '@/modules/library/core/types/bibliographic.types';
import { normalizeRectCoordsToBoxes } from '@/modules/library/core/domain/annotation-coords.domain';
import { isRecord } from '@/modules/library/core/domain/type-guards.domain';

function isItemDetailRecord(v: Record<string, unknown>): v is ItemDetail {
  return typeof v === 'object' && v !== null;
}

interface ReaderBootstrapOptions {
  spaceId?: string;
  spaceType?: 'personal' | 'project';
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
    const validSpaceId = normalizeSpaceId(options.spaceId);
    const requestedAttachmentId = options.attachmentId?.trim() || undefined;
    const flightKey = [
      'reader-bootstrap',
      validSpaceId ? `space:${validSpaceId}` : `user:${userId}`,
      userId,
      itemId,
      requestedAttachmentId || 'primary',
    ].join(':');

    return this.singleFlight.execute(flightKey, async () => {
      const [rawItem, fulltextResult, accessContract, bufferedProgress] =
        await Promise.all([
          this.itemQueryService.getItem(userId, itemId, validSpaceId),
          this.fulltextService?.getFulltext
            ? this.withBranchDeadline(
                this.fulltextService.getFulltext(
                  userId,
                  itemId,
                  validSpaceId,
                  requestedAttachmentId,
                ),
              )
            : Promise.resolve(undefined),
          this.withBranchDeadline(
            this.itemQueryService.getPermissions(
              userId,
              validSpaceId,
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
        ? itemRec.attachments.filter(isRecord)
        : [];

      const primaryFileObj = isRecord(itemRec.primaryFile)
        ? itemRec.primaryFile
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
      const resolvedAttachment: Record<string, unknown> | null =
        selectedRawAttachment
          ? {
              ...selectedRawAttachment,
              annotations: (Array.isArray(selectedRawAttachment.annotations)
                ? selectedRawAttachment.annotations.filter(isRecord)
                : []
              ).map((ann) => this.normalizeReaderAnnotation(ann)),
            }
          : null;
      const normalizedAttachments: Array<Record<string, unknown>> =
        rawAttachments.map((att) =>
          att === selectedRawAttachment && resolvedAttachment
            ? resolvedAttachment
            : att,
        );
      itemRec.attachments = normalizedAttachments;

      const activeAttachmentId =
        typeof resolvedAttachment?.id === 'string'
          ? resolvedAttachment.id
          : typeof resolvedAttachment?.attachmentId === 'string'
            ? resolvedAttachment.attachmentId
            : primaryAttachmentId;

      const annotations = Array.isArray(resolvedAttachment?.annotations)
        ? resolvedAttachment.annotations.filter(isRecord)
        : [];

      const bufferedAttachmentId = bufferedProgress?.attachmentId?.trim();
      const bufferMatchesActiveAttachment =
        Boolean(bufferedProgress) &&
        (!bufferedAttachmentId ||
          !activeAttachmentId ||
          bufferedAttachmentId === activeAttachmentId);
      const bufferedByAtt =
        activeAttachmentId &&
        isRecord(bufferedProgress?.scrollPosition) &&
        isRecord(bufferedProgress.scrollPosition.byAttachment) &&
        isRecord(
          bufferedProgress.scrollPosition.byAttachment[activeAttachmentId],
        )
          ? bufferedProgress.scrollPosition.byAttachment[activeAttachmentId]
          : undefined;

      const resolvedCurrentPage =
        bufferMatchesActiveAttachment &&
        typeof bufferedProgress?.currentPage === 'number'
          ? bufferedProgress.currentPage
          : !bufferMatchesActiveAttachment &&
              typeof bufferedByAtt?.currentPage === 'number'
            ? bufferedByAtt.currentPage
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
          bufferMatchesActiveAttachment &&
          typeof bufferedProgress?.currentPage === 'number'
            ? bufferedProgress.currentPage
            : !bufferMatchesActiveAttachment &&
                typeof bufferedByAtt?.currentPage === 'number'
              ? bufferedByAtt.currentPage
              : typeof itemRec.lastReadPage === 'number'
                ? itemRec.lastReadPage
                : resolvedCurrentPage,
        scrollPosition:
          bufferMatchesActiveAttachment &&
          bufferedProgress?.scrollPosition !== undefined
            ? bufferedProgress.scrollPosition
            : (bufferedByAtt ?? itemRec.scrollPosition ?? null),
        lastReadAt:
          bufferMatchesActiveAttachment &&
          typeof bufferedProgress?.lastReadAt === 'string'
            ? bufferedProgress.lastReadAt
            : typeof itemRec.lastReadAt === 'string'
              ? itemRec.lastReadAt
              : null,
        lastOpenedAt:
          bufferMatchesActiveAttachment &&
          typeof bufferedProgress?.lastOpenedAt === 'string'
            ? bufferedProgress.lastOpenedAt
            : typeof itemRec.lastOpenedAt === 'string'
              ? itemRec.lastOpenedAt
              : null,
      };
      itemRec.readingState = readingState;

      const relations = Array.isArray(itemRec.relations)
        ? itemRec.relations.filter(isRecord)
        : [];
      const notes = Array.isArray(itemRec.notes)
        ? itemRec.notes.filter(isRecord)
        : [];

      const degradedBranches: string[] = [];
      if (this.fulltextService?.getFulltext && fulltextResult === undefined) {
        degradedBranches.push('fulltext');
      }
      if (accessContract === undefined) {
        degradedBranches.push('permissions');
      }

      if (!isItemDetailRecord(itemRec)) {
        return null;
      }
      const resolvedItem: ItemDetail = itemRec;

      return {
        spaceType:
          options.spaceType ??
          (validSpaceId ? ('project' as const) : ('personal' as const)),
        spaceId: validSpaceId ?? userId,
        ...(degradedBranches.length > 0
          ? { degraded: true, degradedBranches }
          : {}),
        item: resolvedItem,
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
