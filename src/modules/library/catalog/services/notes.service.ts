import {
  Injectable,
  Inject,
  Logger,
  NotFoundException,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { RedisCacheService } from '@/core';
import { ItemCacheCoordinator } from './item-cache.service';
import { NotesRepository } from '@/modules/library/catalog/repositories/notes.repository';
import {
  CreateNoteData,
  UpdateNoteData,
} from '@/modules/library/catalog/types/catalog.types';
import {
  asRecord,
  getStringField,
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';
import {
  formatLiteratureNoteMarkdown,
  appendAnnotationsToLiteratureNoteMarkdown,
  isLiteratureNoteCandidate,
  FormatNoteOptions,
  sanitizeNoteTitle,
  sanitizeNoteContent,
} from '@/modules/library/catalog/domain/notes.domain';

import {
  TransactionHelpers,
  UNIT_OF_WORK,
  IUnitOfWork,
  normalizeSpaceId,
  ConfigurationException,
  LIBRARY_EVENT_TYPES,
} from '@/modules/library/core';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';
import { ItemQueryService } from './item-query.service';

@Injectable()
export class NotesService {
  private readonly logger = new Logger(NotesService.name);

  private readonly cacheCoordinator: ItemCacheCoordinator;

  constructor(
    private readonly repo: NotesRepository,
    @Optional() @Inject(UNIT_OF_WORK) private readonly libraryTx: IUnitOfWork,
    @Optional()
    private readonly itemQuery?: ItemQueryService,
    @Optional()
    @Inject(RedisCacheService)
    private readonly cache?: RedisCacheService,
    @Optional()
    @Inject(ItemCacheCoordinator)
    cacheCoordinator?: ItemCacheCoordinator,
  ) {
    this.cacheCoordinator =
      cacheCoordinator ?? new ItemCacheCoordinator(this.cache);
  }

  private async invalidateNoteItemCaches(
    userId?: string,
    spaceId?: string | null,
    itemId?: string | null,
  ): Promise<void> {
    const validSpaceId = normalizeSpaceId(spaceId);
    if (itemId) {
      await this.cacheCoordinator.invalidateItemCache(
        itemId,
        userId,
        validSpaceId,
      );
    } else if (userId) {
      await this.cacheCoordinator.invalidateScopeListCache(
        userId,
        validSpaceId,
      );
    }
  }

  async listNotes(userId: string, itemId?: string, spaceId?: string) {
    return this.repo.findMany(userId, itemId, spaceId);
  }

  async getNote(userId: string, id: string, spaceId?: string) {
    return this.repo.findById(userId, id, undefined, spaceId);
  }

  async createNote(userId: string, data: CreateNoteData) {
    if (data.contentJson !== undefined && data.contentJson !== null) {
      if (
        typeof data.contentJson !== 'object' ||
        Array.isArray(data.contentJson)
      ) {
        throw new BadRequestException(
          'contentJson must be a valid JSON object',
        );
      }
      const serialized = JSON.stringify(data.contentJson);
      if (serialized.length > 2_000_000) {
        throw new BadRequestException(
          'contentJson exceeds maximum size of 2MB',
        );
      }
    }
    if (data.itemId && this.itemQuery) {
      const exists = await this.itemQuery.exists(
        userId,
        data.itemId,
        data.spaceId,
      );
      if (!exists) {
        throw new NotFoundException(`Item not found`);
      }
    }
    let ranPostCommitHook = false;
    const createdNote = await this.libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
        const sanitizedData: CreateNoteData = {
          ...data,
          title: sanitizeNoteTitle(data.title),
          contentMd:
            data.contentMd !== undefined
              ? sanitizeNoteContent(data.contentMd)
              : '',
        };
        const note = await this.repo.create(userId, sanitizedData, tx);
        const effectiveSpaceId = normalizeSpaceId(sanitizedData.spaceId);
        const eventScope = { userId, spaceId: effectiveSpaceId };

        await helpers.appendChange(eventScope, {
          entityType: 'Note',
          entityId: note.id,
          action: 'create',
          version: note.version,
          data: note,
        });

        await helpers.publishOutbox(
          eventScope,
          note.id,
          LIBRARY_EVENT_TYPES.NOTE_CREATED,
          note,
        );

        const noteRec = note as { spaceId?: string | null } | null | undefined;
        const noteSpaceId =
          noteRec?.spaceId ??
          (noteRec?.spaceId && noteRec.spaceId !== userId
            ? noteRec.spaceId
            : data.spaceId);
        helpers?.onAfterCommit?.(() =>
          this.invalidateNoteItemCaches(
            userId,
            noteSpaceId,
            note?.itemId ?? data.itemId,
          ),
        );

        return note;
      },
    );

    if (!ranPostCommitHook) {
      const createdNoteRec = createdNote as
        { spaceId?: string | null } | null | undefined;
      await this.invalidateNoteItemCaches(
        userId,
        createdNoteRec?.spaceId ??
          (createdNoteRec?.spaceId && createdNoteRec.spaceId !== userId
            ? createdNoteRec.spaceId
            : data.spaceId),
        createdNote?.itemId ?? data.itemId,
      );
    }
    return createdNote;
  }

  async updateNote(
    userId: string,
    id: string,
    data: UpdateNoteData,
    spaceId?: string,
  ) {
    if (data.contentJson !== undefined && data.contentJson !== null) {
      if (
        typeof data.contentJson !== 'object' ||
        Array.isArray(data.contentJson)
      ) {
        throw new BadRequestException(
          'contentJson must be a valid JSON object',
        );
      }
      const serialized = JSON.stringify(data.contentJson);
      if (serialized.length > 2_000_000) {
        throw new BadRequestException(
          'contentJson exceeds maximum size of 2MB',
        );
      }
    }
    const resolvedVersion = data?.expectedVersion;
    const effectiveSpaceId = normalizeSpaceId(spaceId);

    let ranPostCommitHook = false;
    const updatedNote = await this.libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
        const sanitizedData: UpdateNoteData = {
          ...data,
          ...(data.title !== undefined
            ? { title: sanitizeNoteTitle(data.title) }
            : {}),
          ...(data.contentMd !== undefined
            ? { contentMd: sanitizeNoteContent(data.contentMd) }
            : {}),
        };
        const updated = await this.repo.update(
          userId,
          id,
          resolvedVersion,
          sanitizedData,
          tx,
          effectiveSpaceId,
        );

        const updatedRec = updated as {
          spaceId?: string | null;
        };
        const noteSpaceId =
          effectiveSpaceId ||
          updatedRec.spaceId ||
          (updatedRec.spaceId && updatedRec.spaceId !== userId
            ? updatedRec.spaceId
            : undefined);
        const eventScope = { userId, spaceId: noteSpaceId };

        await helpers.appendChange(eventScope, {
          entityType: 'Note',
          entityId: updated.id,
          action: 'update',
          version: updated.version,
          data: updated,
        });

        await helpers.publishOutbox(
          eventScope,
          updated.id,
          LIBRARY_EVENT_TYPES.NOTE_UPDATED,
          updated,
        );

        helpers?.onAfterCommit?.(() =>
          this.invalidateNoteItemCaches(userId, noteSpaceId, updated?.itemId),
        );

        return updated;
      },
    );

    if (!ranPostCommitHook) {
      const updatedNoteRec = updatedNote as
        { spaceId?: string | null } | null | undefined;
      await this.invalidateNoteItemCaches(
        userId,
        updatedNoteRec?.spaceId ??
          (updatedNoteRec?.spaceId && updatedNoteRec.spaceId !== userId
            ? updatedNoteRec.spaceId
            : effectiveSpaceId),
        updatedNote?.itemId,
      );
    }
    return updatedNote;
  }

  async deleteNote(
    userId: string,
    id: string,
    expectedVersion?: number,
    spaceId?: string,
  ): Promise<boolean> {
    const validSpaceId = normalizeSpaceId(spaceId);
    let deletedItemId: string | null | undefined;
    let deletedSpaceId: string | undefined = validSpaceId;
    let ranPostCommitHook = false;

    const deleted = await this.libraryTx.executeInTransaction(
      async (tx: Prisma.TransactionClient, helpers: TransactionHelpers) => {
        ranPostCommitHook = typeof helpers?.onAfterCommit === 'function';
        const existing = await this.repo.findById(userId, id, tx, validSpaceId);
        const existingRec = existing as
          { spaceId?: string | null } | null | undefined;
        deletedItemId = existing?.itemId;
        deletedSpaceId =
          validSpaceId ||
          existingRec?.spaceId ||
          (existingRec?.spaceId && existingRec.spaceId !== userId
            ? existingRec.spaceId
            : undefined);

        const isDeleted = await this.repo.softDelete(
          userId,
          id,
          expectedVersion,
          tx,
          validSpaceId,
        );

        if (isDeleted) {
          const eventScope = { userId, spaceId: deletedSpaceId };

          await helpers.appendChange(eventScope, {
            entityType: 'Note',
            entityId: id,
            action: 'delete',
            version: existing?.version ?? 1,
            data: { id, itemId: deletedItemId },
          });

          await helpers.recordTombstone(eventScope, {
            entityType: 'Note',
            entityId: id,
          });

          await helpers.publishOutbox(
            eventScope,
            id,
            LIBRARY_EVENT_TYPES.NOTE_DELETED,
            {
              id,
              itemId: deletedItemId,
              deletedAt: new Date(),
            },
          );

          helpers?.onAfterCommit?.(() =>
            this.invalidateNoteItemCaches(
              userId,
              deletedSpaceId,
              deletedItemId,
            ),
          );
        }

        return isDeleted;
      },
    );

    if (deleted && !ranPostCommitHook) {
      await this.invalidateNoteItemCaches(
        userId,
        deletedSpaceId,
        deletedItemId,
      );
    }

    return deleted;
  }

  async reassignToItem(
    sourceItemIds: string[],
    targetItemId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    return this.repo.reassignToItem(sourceItemIds, targetItemId, tx);
  }

  async createLiteratureNote(
    userId: string,
    itemId: string,
    content: string,
    source?: string,
    tx?: Prisma.TransactionClient,
    spaceId?: string | null,
  ): Promise<void> {
    return this.repo.createLiteratureNote(
      userId,
      itemId,
      content,
      source,
      tx,
      spaceId,
    );
  }

  async extractNotesFromAnnotations(
    userId: string,
    itemId: string,
    options?: FormatNoteOptions,
    spaceId?: string,
  ) {
    const opts: FormatNoteOptions = {
      ...options,
      ...(spaceId ? { spaceId } : {}),
    };
    if (!this.itemQuery) {
      throw new ConfigurationException(
        'ItemQueryService is required to extract notes from annotations',
      );
    }
    const item = await this.itemQuery.findById(userId, itemId, opts.spaceId);
    if (!item) {
      throw new NotFoundException(`Item ${itemId} not found`);
    }

    const effectiveSpaceId = normalizeSpaceId(
      opts.spaceId ||
        ('spaceId' in item && typeof item.spaceId === 'string'
          ? item.spaceId
          : undefined),
    );

    const hasFilterOpts =
      Boolean(opts.attachmentId) ||
      Boolean(opts.annotationIds && opts.annotationIds.length > 0);
    let annotations = hasFilterOpts
      ? await this.repo.findItemAnnotations(itemId, {
          attachmentId: opts.attachmentId,
          annotationIds: opts.annotationIds,
          userId,
          spaceId: effectiveSpaceId,
        })
      : await this.repo.findItemAnnotations(itemId, {
          userId,
          spaceId: effectiveSpaceId,
        });

    if (typeof opts.tagColor === 'string' && opts.tagColor.trim()) {
      const targetColor = opts.tagColor.trim().toLowerCase();
      if (targetColor !== 'true' && targetColor !== 'false') {
        annotations = annotations.filter(
          (a) => (a.color ?? '').toLowerCase() === targetColor,
        );
      }
    }

    if (annotations.length === 0) {
      return {
        success: true,
        totalExtracted: 0,
        message: 'No annotations found for this item',
      };
    }

    const extractedAnnotationTags = annotations.flatMap((a) =>
      Array.isArray(a.tags) ? a.tags : [],
    );

    const itemRecord = asRecord(item);
    const rawNotesSource = Array.isArray(itemRecord.notes)
      ? itemRecord.notes
      : Array.isArray(itemRecord.notesList)
        ? itemRecord.notesList
        : [];
    const rawItemNotes = rawNotesSource.filter(isRecord);

    const candidateNoteId =
      opts.noteId ||
      getStringField(asRecord(opts), 'targetNoteId') ||
      (() => {
        const foundLit = rawItemNotes.find(
          (n) => typeof n?.id === 'string' && isLiteratureNoteCandidate(n),
        );
        return typeof foundLit?.id === 'string' ? foundLit.id : undefined;
      })();

    if (candidateNoteId) {
      const preloadedCandidate = rawItemNotes.find(
        (n) =>
          n &&
          n.id === candidateNoteId &&
          !n.deletedAt &&
          (typeof n.contentMd === 'string' || typeof n.content === 'string'),
      );
      const existingNote = preloadedCandidate
        ? {
            id: String(preloadedCandidate.id),
            title:
              typeof preloadedCandidate.title === 'string'
                ? preloadedCandidate.title
                : 'Literature Notes',
            contentMd:
              typeof preloadedCandidate.contentMd === 'string'
                ? preloadedCandidate.contentMd
                : toSafeString(preloadedCandidate.content),
            tags: Array.isArray(preloadedCandidate.tags)
              ? preloadedCandidate.tags.filter(
                  (t): t is string => typeof t === 'string',
                )
              : [],
            version:
              typeof preloadedCandidate.version === 'number'
                ? preloadedCandidate.version
                : undefined,
          }
        : await this.getNote(userId, candidateNoteId, effectiveSpaceId).catch(
            () => null,
          );
      if (existingNote) {
        const mergedTags = normalizeTags(
          [
            ...(Array.isArray(existingNote.tags) ? existingNote.tags : []),
            'literature-note',
            'highlights',
            ...extractedAnnotationTags,
          ],
          { allowManualAcademicTerms: true },
        );
        const existingContent = (existingNote.contentMd || '').trim();
        const { markdown: nextMarkdown, addedCount } =
          appendAnnotationsToLiteratureNoteMarkdown(
            item,
            existingContent,
            annotations,
            opts,
          );

        const updatedNote =
          nextMarkdown !== existingContent ||
          mergedTags.length !== (existingNote.tags?.length ?? 0)
            ? await this.updateNote(
                userId,
                existingNote.id,
                {
                  expectedVersion: existingNote.version,
                  contentMd: nextMarkdown,
                  tags: mergedTags,
                },
                effectiveSpaceId,
              )
            : existingNote;
        return {
          ...asRecord(updatedNote),
          success: true,
          noteId: updatedNote.id,
          totalExtracted: annotations.length,
          addedCount,
          literatureNote: updatedNote,
        };
      }
    }

    const markdown = formatLiteratureNoteMarkdown(item, annotations, opts);
    const note = await this.createNote(userId, {
      itemId,
      spaceId: effectiveSpaceId,
      title: `Literature Notes — ${item.title?.slice(0, 50) || 'Untitled'}`,
      contentMd: markdown,
      createdById: userId,
      tags: normalizeTags(
        ['literature-note', 'highlights', ...extractedAnnotationTags],
        { allowManualAcademicTerms: true },
      ),
    });

    return {
      ...asRecord(note),
      success: true,
      noteId: note.id,
      totalExtracted: annotations.length,
      literatureNote: note,
    };
  }
}
