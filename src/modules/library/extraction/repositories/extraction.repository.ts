import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import { Prisma } from '@prisma/client';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';
import { buildTipTapDocFromText } from '@/modules/library/core/domain/renamer.domain';
import {
  normalizeProjectSpaceId,
  resolveSpaceId,
  ItemProvenancePolicy,
  deriveFirstAuthor,
  syncItemDenormalizedCountsInClient,
  getArrayField,
  getCountAll,
  getProp,
  getStringField,
  isRecord,
  toJsonObject,
  toJsonValue,
  toSafeString,
  toStringArray,
} from '@/modules/library/core';
import {
  sanitizeExtractedItemUpdateAgainstFreshState,
  isRejectedCitedIdentifier,
  disambiguateCitationKey,
  resolveOrCreateTags,
} from '@/modules/library/extraction/specifications/metadata-merge.policy';

function isTransactionClientArg(val: unknown): val is Prisma.TransactionClient {
  return typeof val === 'object' && val !== null && '$queryRaw' in val;
}

@Injectable()
export class ExtractionRepository {
  constructor(private readonly prisma: PrismaService) {}

  private getClient(tx?: Prisma.TransactionClient) {
    return tx ?? this.prisma;
  }

  async getExtractionStatusBreakdown(
    scopeOrTx?:
      { userId?: string; projectId?: string | null } | Prisma.TransactionClient,
    tx?: Prisma.TransactionClient,
  ): Promise<Record<string, number>> {
    const isScopeObj =
      scopeOrTx !== undefined &&
      typeof scopeOrTx === 'object' &&
      scopeOrTx !== null &&
      !isTransactionClientArg(scopeOrTx);
    const scope = isScopeObj ? scopeOrTx : undefined;
    const effectiveTx = isScopeObj
      ? tx
      : isTransactionClientArg(scopeOrTx)
        ? scopeOrTx
        : undefined;
    const client = this.getClient(effectiveTx);
    if (typeof client.attachment?.groupBy !== 'function') return {};
    const validProjectId = normalizeProjectSpaceId(scope?.projectId);
    const itemScopeWhere: Prisma.LibraryItemWhereInput | undefined =
      validProjectId
        ? { spaceId: validProjectId, deletedAt: null }
        : scope?.userId
          ? { spaceId: scope.userId, deletedAt: null }
          : undefined;
    const groups = await client.attachment.groupBy({
      by: ['extractionStatus'],
      where: {
        deletedAt: null,
        ...(itemScopeWhere ? { item: itemScopeWhere } : {}),
      },
      _count: { _all: true },
    });
    const breakdown: Record<string, number> = {};
    for (const row of groups) {
      const statusKey = row.extractionStatus ?? 'UNKNOWN';
      breakdown[statusKey] = getCountAll(row);
    }
    return breakdown;
  }

  async claimPendingOrRetryable(
    attachmentId: string,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    return client.attachment.updateMany({
      where: {
        id: attachmentId,
        deletedAt: null,
        item: { deletedAt: null },
        extractionStatus: { in: ['PENDING', 'FAILED_RETRYABLE'] },
      },
      data: {
        extractionStatus: 'PROCESSING',
        extractionAttempts: { increment: 1 },
        extractionStartedAt: new Date(),
      },
    });
  }

  async claimStaleProcessing(
    attachmentId: string,
    staleCutoff: Date,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    return client.attachment.updateMany({
      where: {
        id: attachmentId,
        deletedAt: null,
        item: { deletedAt: null },
        extractionStatus: 'PROCESSING',
        extractionStartedAt: { lt: staleCutoff },
      },
      data: {
        extractionStatus: 'PROCESSING',
        extractionAttempts: { increment: 1 },
        extractionStartedAt: new Date(),
      },
    });
  }

  async findUniqueAttachment<S extends Prisma.AttachmentSelect>(
    attachmentId: string,
    options: { select: S },
    tx?: Prisma.TransactionClient,
  ): Promise<Prisma.AttachmentGetPayload<{ select: S }> | null>;
  async findUniqueAttachment<I extends Prisma.AttachmentInclude>(
    attachmentId: string,
    options: { include: I },
    tx?: Prisma.TransactionClient,
  ): Promise<Prisma.AttachmentGetPayload<{ include: I }> | null>;
  async findUniqueAttachment(
    attachmentId: string,
    options?: undefined,
    tx?: Prisma.TransactionClient,
  ): Promise<Prisma.AttachmentGetPayload<Record<string, never>> | null>;
  async findUniqueAttachment(
    attachmentId: string,
    options?: {
      select?: Prisma.AttachmentSelect;
      include?: Prisma.AttachmentInclude;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<unknown> {
    const client = this.getClient(tx);
    if (options?.select) {
      return client.attachment.findUnique({
        where: { id: attachmentId },
        select: options.select,
      });
    }
    return client.attachment.findUnique({
      where: { id: attachmentId },
      include: options?.include,
    });
  }

  async updateAttachmentFileId(
    attachmentId: string,
    fileId: string,
    tx?: Prisma.TransactionClient,
  ) {
    return this.getClient(tx).attachment.update({
      where: { id: attachmentId },
      data: { fileId },
    });
  }

  async saveMetadataSourceRecord(
    itemId: string,
    sourceProvider: string,
    rawPayload: Prisma.InputJsonValue,
    tx?: Prisma.TransactionClient,
    sourceUri?: string,
  ) {
    const rawAttachmentId = getStringField(rawPayload, 'attachmentId');
    const resolvedSourceUri =
      sourceUri?.trim() ||
      (rawAttachmentId ? rawAttachmentId.trim() : undefined);

    const execute = async (
      client: Prisma.TransactionClient | PrismaService,
    ) => {
      const existingRecords = await client.itemMetadata.findMany({
        where: {
          itemId,
          sourceProvider,
          ...(resolvedSourceUri ? { sourceUri: resolvedSourceUri } : {}),
        },
        select: { id: true, rawPayload: true, sourceUri: true },
      });

      const newFileId = getStringField(rawPayload, 'fileId');

      const supersededFileIds: string[] = [];
      if (existingRecords.length > 0) {
        for (const existing of existingRecords) {
          const payloadObj = isRecord(existing.rawPayload)
            ? existing.rawPayload
            : null;
          if (
            payloadObj?.isOffloaded === true &&
            typeof payloadObj.fileId === 'string' &&
            payloadObj.fileId.length > 0 &&
            payloadObj.fileId !== newFileId
          ) {
            supersededFileIds.push(payloadObj.fileId);
          }
        }

        await client.itemMetadata.deleteMany({
          where: {
            id: { in: existingRecords.map((r) => r.id) },
          },
        });
      }

      const created = await client.itemMetadata.create({
        data: {
          itemId,
          sourceProvider,
          ...(resolvedSourceUri ? { sourceUri: resolvedSourceUri } : {}),
          rawPayload,
        },
      });

      return {
        ...created,
        supersededFileIds,
      };
    };

    if (tx) {
      return execute(tx);
    }
    if (typeof this.prisma.$transaction === 'function') {
      return this.prisma.$transaction((innerTx) => execute(innerTx));
    }
    return execute(this.prisma);
  }

  async upsertAttachmentStructure(
    data: {
      attachmentId: string;
      itemId: string;
      qualityScore?: number | null;
      engineUsed?: string | null;
      pageCount?: number;
      sections?: Prisma.InputJsonValue;
      figures?: Prisma.InputJsonValue;
      tables?: Prisma.InputJsonValue;
      formulas?: Prisma.InputJsonValue;
      references?: Prisma.InputJsonValue;
      fulltextFileId?: string | null;
      fulltextByteSize?: number | null;
    },
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    if (typeof client.attachmentStructure?.upsert !== 'function') {
      return null;
    }
    const payload = {
      itemId: data.itemId,
      ...(data.qualityScore !== undefined
        ? { qualityScore: data.qualityScore }
        : {}),
      ...(data.engineUsed !== undefined ? { engineUsed: data.engineUsed } : {}),
      ...(data.pageCount !== undefined ? { pageCount: data.pageCount } : {}),
      ...(data.sections !== undefined ? { sections: data.sections } : {}),
      ...(data.figures !== undefined ? { figures: data.figures } : {}),
      ...(data.tables !== undefined ? { tables: data.tables } : {}),
      ...(data.formulas !== undefined ? { formulas: data.formulas } : {}),
      ...(data.references !== undefined ? { references: data.references } : {}),
      ...(data.fulltextFileId !== undefined
        ? { fulltextFileId: data.fulltextFileId }
        : {}),
      ...(data.fulltextByteSize !== undefined
        ? { fulltextByteSize: data.fulltextByteSize }
        : {}),
    };
    return client.attachmentStructure.upsert({
      where: { attachmentId: data.attachmentId },
      create: {
        attachmentId: data.attachmentId,
        ...payload,
      },
      update: payload,
    });
  }

  async updateItem(
    itemId: string,
    data: Prisma.LibraryItemUpdateInput,
    tx?: Prisma.TransactionClient,
  ) {
    return this.updateItemWithExtractedMetadata(itemId, data, tx);
  }

  async updateItemWithExtractedMetadata(
    itemId: string,
    data: Prisma.LibraryItemUpdateInput,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    const MAX_CAS_ATTEMPTS = 3;

    for (let attempt = 1; attempt <= MAX_CAS_ATTEMPTS; attempt++) {
      const freshItem = await client.libraryItem.findUnique({
        where: { id: itemId },
        select: {
          version: true,
          deletedAt: true,
          spaceId: true,
          createdById: true,
          citationKey: true,
          title: true,
          doi: true,
          arxivId: true,
          pmid: true,
          pmcid: true,
          isbn: true,
          issn: true,
          abstract: true,
          year: true,
          publicationTitle: true,
          itemType: true,
          metadata: true,
        },
      });

      if (!freshItem || freshItem.deletedAt !== null) {
        return null;
      }

      const { sanitizedData, mergedMetadata } =
        await sanitizeExtractedItemUpdateAgainstFreshState({
          data,
          freshItem,
          resolveCitationKey: (candidateKey: string) =>
            disambiguateCitationKey(
              client,
              candidateKey,
              {
                userId: freshItem.createdById,
                projectId:
                  freshItem.spaceId !== freshItem.createdById
                    ? freshItem.spaceId
                    : null,
              },
              itemId,
            ),
        });

      const cas = await client.libraryItem.updateMany({
        where: {
          id: itemId,
          version: freshItem.version,
          deletedAt: null,
        },
        data: {
          version: { increment: 1 },
        },
      });

      if (cas.count === 0) {
        if (attempt < MAX_CAS_ATTEMPTS) {
          continue;
        }
        return null;
      }

      const updateData: Prisma.LibraryItemUpdateInput = {
        ...sanitizedData,
        ...(mergedMetadata !== undefined ? { metadata: mergedMetadata } : {}),
      };

      return client.libraryItem.update({
        where: { id: itemId },
        data: updateData,
        include: {
          contributors: { orderBy: { orderIndex: 'asc' } },
          itemTags: { include: { tag: true } },
          attachments: {
            where: { deletedAt: null },
            include: { revisions: true },
          },
          notesList: { where: { deletedAt: null } },
          collectionItems: { include: { collection: true } },
          identifiers: true,
        },
      });
    }

    return null;
  }

  async indexAttachmentPages(
    attachmentId: string,
    pages: Array<{
      pageIndex: number;
      textContent: string;
      charOffset?: number;
      itemId?: string;
    }>,
    tx?: Prisma.TransactionClient,
    _itemId?: string,
  ): Promise<void> {
    if (!pages || pages.length === 0) return;
    const execute = async (
      client: Prisma.TransactionClient | PrismaService,
    ) => {
      if (!client.fullTextIndex?.deleteMany) return;
      await client.fullTextIndex.deleteMany({
        where: { attachmentId },
      });

      const CHUNK_SIZE = 100;
      for (let i = 0; i < pages.length; i += CHUNK_SIZE) {
        const chunk = pages.slice(i, i + CHUNK_SIZE);
        await client.fullTextIndex.createMany({
          data: chunk.map((page, idx) => ({
            attachmentId,
            pageIndex: page.pageIndex ?? i + idx,
            textContent: (page.textContent || '').replace(/\0/g, ''),
            charOffset: page.charOffset ?? 0,
          })),
        });
      }
    };

    if (tx) {
      await execute(tx);
    } else if (this.prisma.$transaction) {
      await this.prisma.$transaction(async (innerTx) => {
        await execute(innerTx);
      });
    } else {
      await execute(this.prisma);
    }
  }

  async countContributors(itemId: string, tx?: Prisma.TransactionClient) {
    const client = this.getClient(tx);
    return client.contributor.count({
      where: { itemId },
    });
  }

  async createContributors(
    data: Prisma.ContributorCreateManyInput[],
    tx?: Prisma.TransactionClient,
    options?: { skipVersionIncrement?: boolean },
  ) {
    const client = this.getClient(tx);
    const result = await client.contributor.createMany({
      data,
    });
    const itemId = data[0]?.itemId;
    if (itemId && data.length > 0) {
      const firstAuthor = deriveFirstAuthor({
        contributors: data,
      });
      if (firstAuthor) {
        await client.libraryItem.update({
          where: { id: itemId },
          data: {
            firstAuthor,
            ...(options?.skipVersionIncrement
              ? {}
              : { version: { increment: 1 } }),
          },
        });
      }
    }
    return result;
  }

  async markReady(attachmentId: string, tx?: Prisma.TransactionClient) {
    const client = this.getClient(tx);
    if (
      typeof client.attachment?.updateMany === 'function' &&
      typeof client.attachment?.findUnique === 'function'
    ) {
      await client.attachment.updateMany({
        where: {
          id: attachmentId,
          extractionStatus: {
            in: ['PROCESSING', 'PENDING', 'FAILED_RETRYABLE'],
          },
        },
        data: {
          extractionStatus: 'READY',
          extractionCompletedAt: new Date(),
          extractionLastError: null,
        },
      });
      return client.attachment.findUnique({ where: { id: attachmentId } });
    }
    return client.attachment.update({
      where: { id: attachmentId },
      data: {
        extractionStatus: 'READY',
        extractionCompletedAt: new Date(),
        extractionLastError: null,
      },
    });
  }

  async markFailed(
    attachmentId: string,
    status: 'FAILED_FINAL' | 'FAILED_RETRYABLE',
    error: string,
    isFinal: boolean,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    if (
      typeof client.attachment?.updateMany === 'function' &&
      typeof client.attachment?.findUnique === 'function'
    ) {
      await client.attachment.updateMany({
        where: {
          id: attachmentId,
          extractionStatus: { not: 'READY' },
        },
        data: {
          extractionStatus: status,
          extractionLastError: error,
          ...(isFinal ? { extractionCompletedAt: new Date() } : {}),
        },
      });
      return client.attachment.findUnique({ where: { id: attachmentId } });
    }
    return client.attachment.update({
      where: { id: attachmentId },
      data: {
        extractionStatus: status,
        extractionLastError: error,
        ...(isFinal ? { extractionCompletedAt: new Date() } : {}),
      },
    });
  }

  async findScopePapers(
    scope: { userId?: string; projectId?: string | null } | string,
    excludeItemId: string,
    hintsOrTx?:
      | { dois?: string[]; years?: number[]; limit?: number }
      | Prisma.TransactionClient,
    tx?: Prisma.TransactionClient,
  ) {
    const isHintsObj =
      hintsOrTx !== undefined &&
      typeof hintsOrTx === 'object' &&
      hintsOrTx !== null &&
      !isTransactionClientArg(hintsOrTx);
    const hints = isHintsObj ? hintsOrTx : undefined;
    const effectiveTx = isHintsObj
      ? tx
      : isTransactionClientArg(hintsOrTx)
        ? hintsOrTx
        : undefined;

    const client = this.getClient(effectiveTx);
    let scopeWhere: Prisma.LibraryItemWhereInput;
    if (typeof scope === 'object' && scope !== null) {
      const normalizedProjectId = normalizeProjectSpaceId(scope.projectId);
      const validUserId =
        typeof scope.userId === 'string' &&
        scope.userId.trim().length > 0 &&
        scope.userId !== 'system'
          ? scope.userId.trim()
          : undefined;
      if (normalizedProjectId) {
        scopeWhere = { spaceId: normalizedProjectId };
      } else if (validUserId) {
        scopeWhere = { spaceId: validUserId };
      } else {
        return [];
      }
    } else if (
      typeof scope === 'string' &&
      scope.trim().length > 0 &&
      scope !== 'system'
    ) {
      const cleanScope = scope.trim();
      scopeWhere = { spaceId: cleanScope };
    } else {
      return [];
    }

    const cleanDois =
      hints?.dois?.filter((d): d is string => Boolean(d && d.trim())) ?? [];
    const cleanYears =
      hints?.years?.filter(
        (y): y is number => typeof y === 'number' && Number.isFinite(y),
      ) ?? [];

    const hintOrFilters: Prisma.LibraryItemWhereInput[] = [];
    if (cleanDois.length > 0) {
      hintOrFilters.push({ doi: { in: cleanDois } });
    }
    if (cleanYears.length > 0) {
      hintOrFilters.push({ year: { in: cleanYears } });
    }

    const combinedWhere: Prisma.LibraryItemWhereInput = {
      ...scopeWhere,
      id: { not: excludeItemId },
      deletedAt: null,
      ...(hintOrFilters.length > 0 ? { OR: hintOrFilters } : {}),
    };

    const takeLimit =
      hints?.limit && hints.limit > 0 ? Math.min(hints.limit, 2000) : 500;

    return client.libraryItem.findMany({
      where: combinedWhere,
      take: takeLimit,
      select: {
        id: true,
        title: true,
        doi: true,
        arxivId: true,
        year: true,
        metadata: true,
        contributors: {
          select: {
            lastName: true,
            fullName: true,
          },
          orderBy: { orderIndex: 'asc' },
          take: 3,
        },
      },
    });
  }

  async upsertItemCitationRelation(
    sourceItemId: string,
    targetItemId: string,
    description: string,
    tx?: Prisma.TransactionClient,
  ) {
    const client = this.getClient(tx);
    const relation = await client.itemRelation.upsert({
      where: {
        sourceItemId_targetItemId_relationType: {
          sourceItemId,
          targetItemId,
          relationType: 'cites',
        },
      },
      update: {},
      create: {
        sourceItemId,
        targetItemId,
        relationType: 'cites',
        description,
      },
    });
    return relation;
  }

  async countItemTags(
    itemId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    return this.getClient(tx).libraryItemTag.count({ where: { itemId } });
  }

  async syncItemTags(
    params: {
      userId: string;
      itemId: string;
      rawTags: string[];
      projectId?: string | null;
      skipVersionIncrement?: boolean;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<string[]> {
    const client = this.getClient(tx);
    const normalized = normalizeTags(params.rawTags);
    if (normalized.length === 0) return [];

    const resolvedTags = await resolveOrCreateTags(
      client,
      params.userId,
      normalized,
      'automatic',
      params.projectId ?? null,
    );

    if (resolvedTags.length > 0) {
      if (typeof client.libraryItemTag?.createMany === 'function') {
        await client.libraryItemTag.createMany({
          data: resolvedTags.map((t) => ({
            itemId: params.itemId,
            tagId: t.id,
            type: 'automatic',
          })),
          skipDuplicates: true,
        });
      } else if (typeof client.libraryItemTag?.upsert === 'function') {
        for (const t of resolvedTags) {
          await client.libraryItemTag.upsert({
            where: { tagId_itemId: { itemId: params.itemId, tagId: t.id } },
            create: { itemId: params.itemId, tagId: t.id, type: 'automatic' },
            update: {},
          });
        }
      }

      const existingItem = await client.libraryItem.findUnique({
        where: { id: params.itemId },
        select: { metadata: true },
      });
      const meta = isRecord(existingItem?.metadata)
        ? existingItem.metadata
        : {};
      const existingTags = toStringArray(getArrayField(meta, 'tags'));
      const rawExistingKeywords = getArrayField(meta, 'keywords');
      const existingKeywords = rawExistingKeywords
        ? toStringArray(rawExistingKeywords)
        : existingTags;
      const mergedTags = Array.from(new Set([...existingTags, ...normalized]));
      const mergedKeywords = Array.from(
        new Set([...existingKeywords, ...normalized]),
      );

      await client.libraryItem.update({
        where: { id: params.itemId },
        data: {
          ...(params.skipVersionIncrement ? {} : { version: { increment: 1 } }),
          metadata: toJsonObject({
            ...meta,
            tags: mergedTags,
            keywords: mergedKeywords,
          }),
        },
      });
    }

    return normalized;
  }

  async countItemNotes(
    itemId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    return this.getClient(tx).libraryNote.count({
      where: { itemId, deletedAt: null },
    });
  }

  async createItemNotes(
    params: {
      userId: string;
      itemId: string;
      notes: Array<{ content: string; type?: string }>;
      projectId?: string | null;
      skipVersionIncrement?: boolean;
    },
    tx?: Prisma.TransactionClient,
  ): Promise<number> {
    const client = this.getClient(tx);
    if (!params.notes || params.notes.length === 0) return 0;

    const existing = await client.libraryNote.findMany({
      where: { itemId: params.itemId, deletedAt: null },
      select: { contentMd: true },
    });
    const existingContents = new Set(existing.map((n) => n.contentMd.trim()));

    const spaceId = resolveSpaceId({
      userId: params.userId,
      projectId: params.projectId,
    });
    const toCreate: Prisma.LibraryNoteCreateManyInput[] = [];
    for (const n of params.notes) {
      const cleanContent = n.content.trim();
      if (!cleanContent || existingContents.has(cleanContent)) continue;
      const title = n.type
        ? `Extracted Note (${n.type})`
        : 'Extracted Document Note';
      const contentJson = buildTipTapDocFromText(cleanContent);
      toCreate.push({
        spaceId,
        createdById: params.userId,
        itemId: params.itemId,
        title,
        contentMd: cleanContent,
        contentJson: toJsonValue(contentJson) ?? Prisma.JsonNull,
        tags: ['extracted', 'automatic'],
        version: 1,
      });
      existingContents.add(cleanContent);
    }

    const createdCount = toCreate.length;
    if (createdCount > 0) {
      if (typeof client.libraryNote?.createMany === 'function') {
        await client.libraryNote.createMany({ data: toCreate });
      } else {
        for (const row of toCreate) {
          await client.libraryNote.create({ data: row });
        }
      }
      if (typeof client.libraryNote?.count === 'function') {
        await syncItemDenormalizedCountsInClient(client, params.itemId, {
          notes: true,
        });
        if (
          !params.skipVersionIncrement &&
          typeof client.libraryItem?.update === 'function'
        ) {
          await client.libraryItem.update({
            where: { id: params.itemId },
            data: { version: { increment: 1 } },
          });
        }
      } else {
        await client.libraryItem.update({
          where: { id: params.itemId },
          data: {
            noteCount: { increment: createdCount },
            ...(params.skipVersionIncrement
              ? {}
              : { version: { increment: 1 } }),
          },
        });
      }
    }

    return createdCount;
  }

  async syncExtractedIdentifiers(
    itemId: string,
    identifiers: Array<{ type: string; value: string; canonicalUri: string }>,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (identifiers.length === 0) return;
    const rawClient = this.getClient(tx);
    const freshItem = rawClient.libraryItem?.findUnique
      ? await rawClient.libraryItem.findUnique({
          where: { id: itemId },
          select: {
            doi: true,
            arxivId: true,
            pmid: true,
            pmcid: true,
            isbn: true,
            issn: true,
            metadata: true,
          },
        })
      : null;
    const freshMeta = isRecord(freshItem?.metadata) ? freshItem.metadata : {};
    const filtered = identifiers.filter((idObj) => {
      if (isRejectedCitedIdentifier(idObj.value, freshMeta.rejectedCitedDoi))
        return false;
      const lower = idObj.type.trim().toLowerCase();
      const t = lower === 'arxivid' || lower === 'arxiv' ? 'arxiv' : lower;
      const metaKey = t === 'arxiv' ? 'arxivId' : t;
      if (
        freshItem &&
        (ItemProvenancePolicy.isFieldLocked(freshMeta, metaKey) ||
          ItemProvenancePolicy.isFieldLocked(freshMeta, t))
      ) {
        return false;
      }
      const existingVal =
        t === 'doi'
          ? freshItem?.doi || freshMeta.doi
          : getProp(freshItem, metaKey) || freshMeta[metaKey] || freshMeta[t];
      const existingStr = toSafeString(existingVal).trim();
      return !(
        existingStr &&
        existingStr.toLowerCase() !== idObj.value.trim().toLowerCase()
      );
    });
    if (filtered.length === 0 || !rawClient.itemIdentifier?.upsert) return;
    await Promise.all(
      filtered.map((idObj) => {
        const lower = idObj.type.trim().toLowerCase();
        const canonicalType =
          lower === 'arxivid' || lower === 'arxiv' ? 'arxiv' : lower;
        return rawClient.itemIdentifier.upsert({
          where: { itemId_type: { itemId, type: canonicalType } },
          update: { value: idObj.value, canonicalUri: idObj.canonicalUri },
          create: {
            itemId,
            type: canonicalType,
            value: idObj.value,
            canonicalUri: idObj.canonicalUri,
          },
        });
      }),
    );
  }
}
