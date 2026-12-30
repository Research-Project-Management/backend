import {
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AccessRepository } from '../access.repository';
import {
  extractRagDocIdFromMetadata,
  hasDirectFileOwnership,
} from '../domain/access.policy';
import {
  buildEnrichedAttachedSources,
  type ResolvedLibrarySourceInfo,
  type ResolvedUploadFileInfo,
} from '../domain/source-enrichment.mapper';
import type {
  DocumentAccessScope,
  ResolvedChatDocuments,
  ResolvedPaperTarget,
} from '../types/access.type';
import { SpaceAccessService } from './space.service';

function toMetaObj(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {};
}

function readTrimmedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

function readPositiveInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number.parseInt(value.trim(), 10);
    return parsed > 0 ? parsed : undefined;
  }
  return undefined;
}

function readNonNegativeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value >= 0) {
    return value;
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    return Number.parseInt(value.trim(), 10);
  }
  return undefined;
}

@Injectable()
export class DocumentAccessService {
  constructor(
    private readonly repo: AccessRepository,
    private readonly spaceAccess: SpaceAccessService,
  ) {}

  private resolvePrimaryAttachmentAndRagId<
    T extends {
      attachmentType?: string | null;
      fileId?: string | null;
      metadata?: unknown;
    },
  >(
    itemMetadata: unknown,
    attachments?: T[] | null,
  ): {
    primaryAtt: T | undefined;
    fileId: string | null;
    ragDocId: string | null;
  } {
    const primaryAtt =
      attachments && attachments.length > 0
        ? attachments.find((att) => att.attachmentType === 'primary_pdf') ||
          attachments[0]
        : undefined;
    const fileId = primaryAtt?.fileId ?? null;
    const ragDocId =
      extractRagDocIdFromMetadata(itemMetadata) ??
      (primaryAtt ? extractRagDocIdFromMetadata(primaryAtt.metadata) : null);
    return { primaryAtt, fileId, ragDocId };
  }

  private async resolveLibraryItemsMap(
    ids: string[],
    scope: DocumentAccessScope,
    knownFileRagIds?: ReadonlyMap<string, string | null>,
  ): Promise<Map<string, ResolvedLibrarySourceInfo>> {
    const itemInfoMap = new Map<string, ResolvedLibrarySourceInfo>();
    if (ids.length === 0) return itemInfoMap;

    const items = await this.repo.findLibraryItemsWithAttachments(ids, scope);
    const pendingFileIds: string[] = [];
    const primaryAttByItem = new Map<
      string,
      { fileId: string | null; ragDocId: string | null }
    >();

    for (const item of items) {
      const { fileId, ragDocId: inlineRagDocId } =
        this.resolvePrimaryAttachmentAndRagId(item.metadata, item.attachments);
      let ragDocId = inlineRagDocId;
      if (!ragDocId && fileId) {
        if (knownFileRagIds?.has(fileId)) {
          ragDocId = knownFileRagIds.get(fileId) ?? null;
        } else {
          pendingFileIds.push(fileId);
        }
      }
      primaryAttByItem.set(item.id, { fileId, ragDocId });
    }

    const fileMetaById = new Map<string, string>();
    if (pendingFileIds.length > 0) {
      const uniqueFileIds = Array.from(new Set(pendingFileIds));
      const storageFiles = await this.repo.findStorageFilesMetadata(
        uniqueFileIds,
        scope,
      );
      for (const file of storageFiles) {
        const extracted = extractRagDocIdFromMetadata(file.metadata);
        if (extracted) {
          fileMetaById.set(file.id, extracted);
        }
      }
    }

    for (const item of items) {
      const resolved = primaryAttByItem.get(item.id);
      const fileId = resolved?.fileId ?? null;
      const ragDocId =
        resolved?.ragDocId ??
        (fileId ? (fileMetaById.get(fileId) ?? null) : null);

      const itemTitle =
        typeof (item as { title?: unknown }).title === 'string'
          ? ((item as { title?: string }).title ?? '')
          : '';

      itemInfoMap.set(item.id, {
        itemId: item.id,
        title: itemTitle,
        fileId,
        ragDocId,
        hasPdf: Boolean(fileId),
      });
    }

    return itemInfoMap;
  }

  async resolveChatDocuments(
    documentIds: string[],
    rawSources?: unknown,
    scope?: DocumentAccessScope,
  ): Promise<ResolvedChatDocuments> {
    const rawList: unknown[] = Array.isArray(rawSources) ? rawSources : [];
    if (documentIds.length === 0 && rawList.length === 0) {
      return { resolvedDocumentIds: [], enrichedSources: [] };
    }
    if (!scope?.userId || !scope?.spaceId) {
      return { resolvedDocumentIds: [], enrichedSources: [] };
    }
    const isPersonalScope = scope.isPersonalScope ?? false;

    const docMap = new Map<string, string>();
    const foundFileIds = new Set<string>();
    const knownFileRagIds = new Map<string, string | null>();
    const uploadFileMap = new Map<string, ResolvedUploadFileInfo>();

    const lookupIds = new Set<string>();
    for (const rawId of documentIds) {
      const cleanId = readTrimmedString(rawId);
      if (cleanId) lookupIds.add(cleanId);
    }
    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const kind = readTrimmedString(rec.kind);
      if (kind && kind !== 'upload') continue;
      for (const field of [
        'source_id',
        'sourceId',
        'file_id',
        'fileId',
        'id',
      ]) {
        const candidate = readTrimmedString(rec[field]);
        if (candidate) lookupIds.add(candidate);
      }
    }

    if (lookupIds.size > 0) {
      const files = await this.repo.findStorageFilesMetadata(
        Array.from(lookupIds),
        scope,
      );
      for (const file of files) {
        const meta = toMetaObj(file.metadata);
        const ragDocId = extractRagDocIdFromMetadata(file.metadata);
        const metaBlob = readTrimmedString(meta.blobId);
        const blobId = readTrimmedString(file.blobId) ?? metaBlob;
        const ragStatus = readTrimmedString(meta.ragStatus);
        const isAiTrackedUpload =
          meta.aiUploaded === true ||
          ragStatus === 'ephemeral' ||
          ragStatus === 'media';
        const isSharedKb =
          ragStatus === 'indexed' ||
          (Boolean(ragDocId) &&
            ragStatus !== 'ephemeral' &&
            ragStatus !== 'media');
        if (
          !isPersonalScope &&
          isAiTrackedUpload &&
          !isSharedKb &&
          file.createdById &&
          file.createdById !== scope.userId
        ) {
          continue;
        }

        foundFileIds.add(file.id);
        const canonicalId = ragDocId ?? blobId;

        knownFileRagIds.set(file.id, canonicalId);
        if (canonicalId) {
          docMap.set(file.id, canonicalId);
          if (blobId) docMap.set(blobId, canonicalId);
        }
        if (isAiTrackedUpload) {
          const info: ResolvedUploadFileInfo = {
            id: file.id,
            blobId,
            filename: readTrimmedString(file.filename),
            ragDocId,
            ragStatus,
          };
          uploadFileMap.set(file.id, info);
          if (blobId) uploadFileMap.set(blobId, info);
        }
      }
    }

    const candidateIdSet = new Set<string>();
    for (const rawId of documentIds) {
      const cleanId = readTrimmedString(rawId);
      if (cleanId && !foundFileIds.has(cleanId)) {
        candidateIdSet.add(cleanId);
      }
    }

    for (const entry of rawList) {
      if (!entry || typeof entry !== 'object') continue;
      const rec = entry as Record<string, unknown>;
      const kind = readTrimmedString(rec.kind);
      if (kind && kind !== 'paper' && kind !== 'library') continue;
      for (const field of [
        'item_id',
        'itemId',
        'source_id',
        'sourceId',
        'id',
      ]) {
        const candidate = readTrimmedString(rec[field]);
        if (candidate && !foundFileIds.has(candidate)) {
          candidateIdSet.add(candidate);
        }
      }
    }

    const itemInfoMap = await this.resolveLibraryItemsMap(
      Array.from(candidateIdSet),
      scope,
      knownFileRagIds,
    );

    const resolvedDocumentIds: string[] = [];
    for (const id of documentIds) {
      const trimmed = readTrimmedString(id);
      if (!trimmed) continue;

      const ragFromFile = docMap.get(id) ?? docMap.get(trimmed);
      if (ragFromFile) {
        resolvedDocumentIds.push(ragFromFile);
        continue;
      }

      if (foundFileIds.has(id) || foundFileIds.has(trimmed)) {
        resolvedDocumentIds.push(foundFileIds.has(id) ? id : trimmed);
        continue;
      }

      const itemInfo = itemInfoMap.get(id) ?? itemInfoMap.get(trimmed);
      const resolvedItemDocId = itemInfo?.ragDocId ?? itemInfo?.fileId;
      if (resolvedItemDocId) {
        resolvedDocumentIds.push(resolvedItemDocId);
      }
    }

    const enrichedSources = buildEnrichedAttachedSources(
      rawList,
      documentIds,
      itemInfoMap,
      uploadFileMap,
    );

    return { resolvedDocumentIds, enrichedSources };
  }

  async resolvePaperTarget(
    userId: string,
    paperOrFileId: string,
  ): Promise<ResolvedPaperTarget> {
    const item = await this.repo.findLibraryItemDetail(paperOrFileId);
    if (item) {
      const canAccess =
        item.createdById === userId ||
        (await this.spaceAccess.hasSpaceOrProjectAccess(userId, item.spaceId));

      if (!canAccess) {
        throw new ForbiddenException('You do not have access to this paper');
      }

      const {
        primaryAtt,
        fileId: primaryFileId,
        ragDocId: inlineRagDocId,
      } = this.resolvePrimaryAttachmentAndRagId(
        item.metadata,
        item.attachments,
      );
      let ragDocId = inlineRagDocId;

      if (!ragDocId && primaryFileId) {
        const itemSpaceId = item.spaceId;
        const [fileRow] = await this.repo.findStorageFilesMetadata(
          [primaryFileId],
          {
            userId,
            spaceId: itemSpaceId,
            isPersonalScope: !item.spaceId,
          },
        );
        ragDocId = extractRagDocIdFromMetadata(fileRow?.metadata);
      }

      const itemMeta =
        item.metadata && typeof item.metadata === 'object'
          ? (item.metadata as Record<string, unknown>)
          : {};
      const pageCount =
        readPositiveInt(primaryAtt?.pageCount) ??
        readPositiveInt(itemMeta.pageCount) ??
        readPositiveInt(itemMeta.totalPages) ??
        readPositiveInt(itemMeta.total_pages);
      const citationCount =
        readNonNegativeInt(itemMeta.citationCount) ??
        readNonNegativeInt(itemMeta.citedByCount) ??
        readNonNegativeInt(itemMeta.cited_by_count);

      return {
        itemId: item.id,
        fileId: primaryFileId,
        title: item.title,
        authors: item.contributors?.map((c) => c.fullName) || [],
        year: item.year ?? undefined,
        doi: item.doi ?? undefined,
        arxivId: item.arxivId ?? undefined,
        venue: item.publicationTitle ?? undefined,
        pageCount,
        citationCount,
        abstract: item.abstract ?? undefined,
        ragDocId,
        spaceId: item.spaceId,
      };
    }

    const file = await this.repo.findStorageFileDetail(paperOrFileId, userId);
    if (file) {
      let canAccess = hasDirectFileOwnership(file, userId);
      if (!canAccess && file.spaceId) {
        canAccess = await this.spaceAccess.hasSpaceOrProjectAccess(
          userId,
          file.spaceId,
        );
      }
      if (
        !canAccess &&
        file.linkedToType?.toLowerCase() === 'project' &&
        file.linkedToId
      ) {
        canAccess = await this.spaceAccess.hasSpaceOrProjectAccess(
          userId,
          file.linkedToId,
        );
      }

      if (!canAccess) {
        throw new ForbiddenException('You do not have access to this file');
      }

      const meta =
        file.metadata && typeof file.metadata === 'object'
          ? (file.metadata as {
              title?: unknown;
              authors?: unknown;
              year?: unknown;
              doi?: unknown;
              abstract?: unknown;
              ragDocId?: unknown;
            })
          : {};

      // Scope is authoritative on the file. A linked Project aggregate is
      // not a substitute for its canonical Space relation.
      const personalSpace = file.spaceId
        ? null
        : await this.repo.ensurePersonalSpace(userId);
      const spaceId = file.spaceId ?? personalSpace?.id;
      if (!spaceId) {
        throw new ForbiddenException(
          'File is not assigned to a canonical Space',
        );
      }

      const authors = Array.isArray(meta.authors)
        ? meta.authors.filter((a): a is string => typeof a === 'string')
        : typeof meta.authors === 'string'
          ? [meta.authors]
          : [];

      return {
        itemId: null,
        fileId: file.id,
        title: typeof meta.title === 'string' ? meta.title : file.filename,
        authors,
        year:
          typeof meta.year === 'number' || typeof meta.year === 'string'
            ? meta.year
            : undefined,
        doi: typeof meta.doi === 'string' ? meta.doi : undefined,
        abstract: typeof meta.abstract === 'string' ? meta.abstract : undefined,
        ragDocId: typeof meta.ragDocId === 'string' ? meta.ragDocId : null,
        spaceId,
      };
    }

    const parentItemId =
      await this.repo.findAttachmentParentItemId(paperOrFileId);
    if (parentItemId) {
      return this.resolvePaperTarget(userId, parentItemId);
    }

    throw new NotFoundException(
      `Paper or scientific file with ID ${paperOrFileId} not found`,
    );
  }
}
