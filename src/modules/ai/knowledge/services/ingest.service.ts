import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as crypto from 'node:crypto';
import { getErrorMessage } from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { LIBRARY_FACADE, type ILibraryFacade } from '@/modules/library';

interface StorageFileReaderPort {
  readOwnedFile(params: {
    fileId: string;
    userId: string;
    projectId?: string;
  }): Promise<{ buffer: Buffer }>;
}

const STORAGE_FILE_READER_PORT = Symbol('STORAGE_FILE_READER_PORT');
import { AI_ENGINE_PORT } from '../../ai.constant';
import { AccessService } from '../../access/services/access.service';
import type { IAiEnginePort } from '../../engine/engine.port';
import type { EngineTimelineDigestInput } from '../../engine/types/engine.type';
import {
  MAX_CHAT_SESSION_FILES,
  MAX_SINGLE_UPLOAD_BYTES,
  canManageProjectKb,
  estimateDocumentChunks,
  isSupportedImageUpload,
} from '../domain/kb-quota.policy';
import { readMetadataRecord } from '../domain/knowledge.mapper';
import { KnowledgeRepository } from '../knowledge.repository';
import type {
  KnowledgeDocumentItem,
  KnowledgeFileJobData,
  KnowledgeUploadOptions,
  KnowledgeUploadResult,
} from '../types/knowledge.type';
import {
  assertSpaceKbQuotaCapacity,
  buildSpaceQuotaSummary,
  demoteStoredFileFromKb,
  promoteStoredFileToKb,
} from './kb-quota.helper';

@Injectable()
export class KnowledgeIngestService {
  private readonly logger = new Logger(KnowledgeIngestService.name);

  constructor(
    private readonly repo: KnowledgeRepository,
    @Inject(AI_ENGINE_PORT)
    private readonly engine: IAiEnginePort,
    private readonly accessService: AccessService,
    @Optional()
    @Inject(STORAGE_FILE_READER_PORT)
    private readonly experimentsPort?: StorageFileReaderPort,
    @Optional()
    @Inject(LIBRARY_FACADE)
    private readonly libraryFacade?: ILibraryFacade,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  async ingestStorageFile(
    data: KnowledgeFileJobData,
    options?: { rethrowOnFailure?: boolean },
  ): Promise<void> {
    const file = await this.repo.findFileById(data.fileId);
    if (!file || file.deletedAt) {
      this.logger.warn(
        `StorageFile ${data.fileId} not found or deleted. Skipping ingest.`,
      );
      return;
    }

    const currentMeta = readMetadataRecord(file.metadata);
    const existingRagDocId =
      typeof currentMeta.ragDocId === 'string' ? currentMeta.ragDocId : '';
    if (currentMeta.ragStatus === 'indexed' && existingRagDocId) {
      this.logger.debug(
        `File ${data.fileId} already indexed (ragDocId=${existingRagDocId}).`,
      );
      return;
    }

    const blobLookupId = file.blobId || data.fileId;
    if (!this.experimentsPort && !this.filesPort?.readOwnedFile) {
      throw new Error('File storage port is not available to read file bytes');
    }

    await this.repo.updateFileMetadata(data.fileId, {
      ...currentMeta,
      ragStatus: 'processing',
      ragStartedAt: new Date().toISOString(),
    });

    try {
      const storageFile = this.experimentsPort
        ? await this.experimentsPort.readOwnedFile({
            fileId: data.fileId,
            userId: data.authorId,
            projectId: data.projectId ?? undefined,
          })
        : await this.filesPort!.readOwnedFile({
            fileId: blobLookupId,
            userId: data.authorId,
            spaceId: file.spaceId,
          });

      if (!storageFile.buffer || storageFile.buffer.length === 0) {
        throw new Error(`Empty buffer for file ${data.fileId}`);
      }
      const resolvedScope = await this.accessService.resolveSpace(
        data.authorId,
        file.spaceId || data.projectId,
      );
      const spaceId = resolvedScope.spaceId;
      const quotaSummary = await buildSpaceQuotaSummary({
        spaceId,
        isPersonalScope: resolvedScope.projectId === null,
        filesPort: this.filesPort,
        repo: this.repo,
      });
      assertSpaceKbQuotaCapacity({
        summary: quotaSummary,
        addedDocs: 1,
        estimatedChunks: estimateDocumentChunks(
          storageFile.buffer.length,
          data.mimeType,
          data.filename,
        ),
      });

      const bibMeta = await this.extractOptionalBibMetadata(
        storageFile.buffer,
        data.filename,
        data.mimeType,
      );

      let ragDocId: string | null = null;
      let chunkCount = 0;
      let pageCount = bibMeta.pageCount;
      let ragError: string | undefined;

      try {
        const ingested = await this.engine.ingestDocument({
          spaceId,
          sourceType: 'file',
          sourceId: data.fileId,
          fileBuffer: storageFile.buffer,
          filename: data.filename,
          mimeType: data.mimeType,
          title: bibMeta.title,
          metadata: {
            authors: bibMeta.authors,
            doi: bibMeta.doi,
            arxivId: bibMeta.arxivId,
            year: bibMeta.year,
            abstract: bibMeta.abstract,
          },
        });
        ragDocId = ingested.source_id || data.fileId;
        chunkCount = ingested.chunks_indexed;
        pageCount = ingested.pages_parsed || pageCount;
        if (quotaSummary.kbChunksUsed + chunkCount > quotaSummary.kbChunksMax) {
          await this.engine
            .deleteKnowledgeSource(spaceId, 'file', ragDocId)
            .catch(() => undefined);
          ragDocId = null;
          chunkCount = 0;
          ragError = `Knowledge Base chunk quota exceeded (${quotaSummary.kbChunksUsed}/${quotaSummary.kbChunksMax})`;
        }
      } catch (engineErr: unknown) {
        ragError = getErrorMessage(engineErr);
        this.logger.warn(
          `AI ingest failed for file ${data.fileId}: ${ragError}`,
        );
      }

      const isIndexed = Boolean(ragDocId);
      await this.repo.updateFileMetadata(data.fileId, {
        ...currentMeta,
        ragDocId: ragDocId || undefined,
        ragStatus: isIndexed ? 'indexed' : 'failed',
        ragIndexedAt: isIndexed ? new Date().toISOString() : undefined,
        ragError: isIndexed ? undefined : ragError || 'AI engine unavailable',
        title: bibMeta.title,
        authors: bibMeta.authors,
        doi: bibMeta.doi,
        arxivId: bibMeta.arxivId,
        year: bibMeta.year,
        abstract: bibMeta.abstract,
        chunkCount,
        pageCount,
      });

      if (!isIndexed && options?.rethrowOnFailure) {
        throw new Error(ragError || 'AI engine unavailable');
      }

      if (isIndexed && ragDocId) {
        await this.propagateToLibrary(
          data.fileId,
          ragDocId,
          data.authorId,
          data.projectId ?? undefined,
        );
      }
    } catch (err: unknown) {
      const errorMessage = getErrorMessage(err);
      this.logger.error(
        `AI knowledge ingest failed for file ${data.fileId}: ${errorMessage}`,
      );
      await this.repo.updateFileMetadata(data.fileId, {
        ...currentMeta,
        ragStatus: 'failed',
        ragError: errorMessage,
      });
      throw err;
    }
  }

  async ingestUploadedBuffer(
    userId: string,
    fileBuffer: Buffer,
    mimeType: string,
    filename: string,
    options?: KnowledgeUploadOptions,
  ): Promise<KnowledgeUploadResult> {
    if (!fileBuffer || fileBuffer.length === 0) {
      throw new BadRequestException('Uploaded file cannot be empty');
    }
    if (fileBuffer.length > MAX_SINGLE_UPLOAD_BYTES) {
      throw new BadRequestException(
        `Uploaded file exceeds single-file limit of ${Math.floor(MAX_SINGLE_UPLOAD_BYTES / (1024 * 1024))} MiB`,
      );
    }

    const scope = await this.accessService.resolveSpace(
      userId,
      options?.spaceId,
    );
    await this.accessService.verifyChatOwnership(
      userId,
      options?.chatId,
      scope,
    );

    if (options?.chatId) {
      const existingInChat = await this.repo.countChatFiles(
        options.chatId,
        scope.spaceId,
      );
      if (existingInChat >= MAX_CHAT_SESSION_FILES) {
        throw new BadRequestException(
          `Maximum ${MAX_CHAT_SESSION_FILES} attached files allowed per chat thread.`,
        );
      }
    }

    const promoteToKb = options?.promoteToKb === true;
    const isImage = isSupportedImageUpload(filename, mimeType);
    if (
      promoteToKb &&
      !isImage &&
      !canManageProjectKb({
        isPersonalScope: scope.projectId === null,
        projectRole: scope.projectRole,
        userId,
        fileCreatedById: userId,
      })
    ) {
      throw new ForbiddenException(
        'Your project role cannot add documents to the shared Knowledge Base',
      );
    }
    const quotaSummary =
      promoteToKb && !isImage
        ? await buildSpaceQuotaSummary({
            spaceId: scope.spaceId,
            isPersonalScope: scope.projectId === null,
            filesPort: this.filesPort,
            repo: this.repo,
          })
        : null;
    if (quotaSummary) {
      assertSpaceKbQuotaCapacity({
        summary: quotaSummary,
        addedDocs: 1,
        estimatedChunks: estimateDocumentChunks(
          fileBuffer.length,
          mimeType,
          filename,
        ),
      });
    }

    const fileNodeId = crypto.randomUUID();
    const resolvedTitle = options?.title || filename;
    let blobId: string | undefined;
    let storedFilename = filename;
    let storedMime = mimeType;

    if (this.filesPort?.uploadFile) {
      const stored = await this.filesPort.uploadFile({
        userId,
        spaceId: scope.spaceId,
        filename,
        mimeType,
        buffer: fileBuffer,
        ownerType: 'ai_file_node',
        ownerId: fileNodeId,
      });
      blobId = stored.blobId;
      storedFilename = stored.filename || filename;
      storedMime = stored.mimeType || mimeType;
      await this.repo.createAiFileNode({
        id: fileNodeId,
        spaceId: scope.spaceId,
        createdById: userId,
        filename: storedFilename,
        mimeType: storedMime,
        size: BigInt(stored.size),
        blobId,
        linkedToType: options?.chatId ? 'ai_chat' : 'ai_upload',
        linkedToId: options?.chatId ?? null,
        metadata: {
          aiUploaded: true,
          blobId,
          title: resolvedTitle,
          kind: isImage ? 'image' : 'document',
          ragStatus: isImage ? 'media' : 'processing',
          ...(options?.chatId ? { chatId: options.chatId } : {}),
          ...(options?.tags ? { tags: options.tags } : {}),
        },
      });
    }

    if (isImage) {
      return {
        id: fileNodeId,
        docId: fileNodeId,
        ...(blobId ? { file_id: blobId } : {}),
        name: storedFilename,
        title: resolvedTitle,
        size: fileBuffer.length,
        chunk_count: 0,
        pages_parsed: 0,
        status: 'media',
        kb_indexed: false,
        kind: 'image',
        space_id: scope.spaceId,
      };
    }

    const engineSourceType: 'file' | 'upload' = blobId ? 'file' : 'upload';
    const engineSourceId = blobId || fileNodeId;
    const res = await this.engine.ingestDocument({
      spaceId: scope.spaceId,
      sourceType: engineSourceType,
      sourceId: engineSourceId,
      fileBuffer,
      filename: storedFilename,
      mimeType: storedMime,
      title: resolvedTitle,
      metadata: {
        user_id: userId,
        file_node_id: fileNodeId,
        ...(options?.chatId ? { chat_id: options.chatId } : {}),
        ...(options?.tags ? { tags: options.tags } : {}),
        ...(promoteToKb ? {} : { ephemeral: true }),
      },
    });

    if (
      promoteToKb &&
      quotaSummary &&
      quotaSummary.kbChunksUsed + res.chunks_indexed > quotaSummary.kbChunksMax
    ) {
      await this.engine
        .deleteKnowledgeSource(scope.spaceId, engineSourceType, res.source_id)
        .catch(() => undefined);
      await this.repo
        .updateFileMetadata(fileNodeId, {
          aiUploaded: true,
          ...(blobId ? { blobId } : {}),
          title: res.title || resolvedTitle,
          kind: 'document',
          ragStatus: 'ephemeral',
          chunkCount: res.chunks_indexed,
          pageCount: res.pages_parsed,
          ...(options?.chatId ? { chatId: options.chatId } : {}),
          ...(options?.tags ? { tags: options.tags } : {}),
        })
        .catch(() => undefined);
      throw new BadRequestException(
        `Document exceeds Knowledge Base chunk quota (${res.chunks_indexed} chunks parsed; remaining ${Math.max(0, quotaSummary.kbChunksMax - quotaSummary.kbChunksUsed)}). Saved as temporary chat file instead.`,
      );
    }

    const finalTitle = res.title || resolvedTitle;
    if (blobId) {
      await this.repo
        .updateFileMetadata(fileNodeId, {
          aiUploaded: true,
          blobId,
          title: finalTitle,
          kind: 'document',
          ragStatus: promoteToKb ? 'indexed' : 'ephemeral',
          ...(promoteToKb ? { ragDocId: res.source_id } : {}),
          chunkCount: res.chunks_indexed,
          pageCount: res.pages_parsed,
          ...(options?.chatId ? { chatId: options.chatId } : {}),
          ...(options?.tags ? { tags: options.tags } : {}),
        })
        .catch(() => undefined);
    }

    return {
      id: fileNodeId,
      docId: fileNodeId,
      ...(blobId ? { file_id: blobId } : {}),
      name: storedFilename,
      title: finalTitle,
      size: fileBuffer.length,
      chunk_count: res.chunks_indexed,
      pages_parsed: res.pages_parsed,
      status: promoteToKb ? 'indexed' : 'ephemeral',
      kb_indexed: promoteToKb,
      kind: 'document',
      space_id: res.space_id,
    };
  }

  async promoteToKnowledgeBase(
    userId: string,
    docId: string,
    rawSpaceId?: string,
  ): Promise<KnowledgeDocumentItem> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    return promoteStoredFileToKb({
      userId,
      spaceId: scope.spaceId,
      isPersonalScope: scope.projectId === null,
      projectRole: scope.projectRole,
      docId,
      repo: this.repo,
      engine: this.engine,
      filesPort: this.filesPort,
    });
  }

  async removeFromKnowledgeBase(
    userId: string,
    docId: string,
    rawSpaceId?: string,
  ): Promise<KnowledgeDocumentItem> {
    const scope = await this.accessService.resolveSpace(userId, rawSpaceId);
    return demoteStoredFileFromKb({
      userId,
      spaceId: scope.spaceId,
      isPersonalScope: scope.projectId === null,
      projectRole: scope.projectRole,
      docId,
      repo: this.repo,
      engine: this.engine,
      logger: this.logger,
    });
  }

  async removeStorageFileKnowledge(params: {
    fileId: string;
    authorId: string;
    projectId?: string | null;
  }): Promise<void> {
    const file = await this.repo.findFileById(params.fileId);
    const meta = readMetadataRecord(file?.metadata);
    const spaceId = file?.spaceId || params.projectId || params.authorId;
    const sourceId =
      typeof meta.ragDocId === 'string' && meta.ragDocId.trim()
        ? meta.ragDocId
        : params.fileId;

    await this.engine
      .deleteKnowledgeSource(spaceId, 'file', sourceId)
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed deleting AI knowledge for file ${params.fileId}: ${getErrorMessage(err)}`,
        );
      });
  }

  async purgeDeletedSpace(spaceId: string): Promise<void> {
    const cleanSpaceId = spaceId.trim();
    if (!cleanSpaceId) return;
    await Promise.allSettled([
      this.engine.deleteSpaceKnowledge(cleanSpaceId),
      this.engine.deleteSpaceThreads(cleanSpaceId),
    ]);
  }

  async syncTimelineDigest(input: EngineTimelineDigestInput): Promise<void> {
    await this.engine.upsertTimelineDigest(input);
  }

  async removeTimelineDigest(
    spaceId: string,
    digestSourceId = 'project-updates',
  ): Promise<void> {
    await this.engine
      .deleteKnowledgeSource(spaceId, 'timeline_digest', digestSourceId)
      .catch((err: unknown) => {
        this.logger.warn(
          `Failed deleting AI timeline digest for ${spaceId}/${digestSourceId}: ${getErrorMessage(err)}`,
        );
      });
  }

  private async extractOptionalBibMetadata(
    buffer: Buffer,
    filename: string,
    mimeType: string,
  ): Promise<{
    title: string;
    authors?: string[];
    doi?: string;
    arxivId?: string;
    year?: number;
    abstract?: string;
    pageCount: number;
  }> {
    const fallbackTitle = filename || 'Untitled';
    const isPdf =
      mimeType.toLowerCase().includes('pdf') ||
      filename.toLowerCase().endsWith('.pdf');
    if (!isPdf || !this.libraryFacade?.extractDocumentFromBuffer) {
      return { title: fallbackTitle, pageCount: 0 };
    }

    try {
      const extracted = await this.libraryFacade.extractDocumentFromBuffer(
        buffer,
        { maxPages: 2, headerOnly: true },
      );
      return {
        title: extracted.metadata?.title || fallbackTitle,
        authors: extracted.metadata?.authors,
        doi: extracted.metadata?.doi,
        arxivId: extracted.metadata?.arxivId,
        year: extracted.metadata?.year,
        abstract: extracted.metadata?.abstract,
        pageCount: Array.isArray(extracted.pages) ? extracted.pages.length : 0,
      };
    } catch {
      return { title: fallbackTitle, pageCount: 0 };
    }
  }

  private async propagateToLibrary(
    fileId: string,
    ragDocId: string,
    userId: string,
    projectId?: string,
  ): Promise<void> {
    if (!this.libraryFacade) return;
    try {
      const scope = { userId, projectId };
      const attachment = await this.libraryFacade.findAttachmentByFileId(
        fileId,
        scope,
      );
      if (!attachment) return;

      await this.libraryFacade.updateAttachmentProcessingStatus(
        attachment.id,
        'indexed',
        { ragDocId, ragStatus: 'indexed' },
        scope,
      );
      if (attachment.itemId) {
        await this.libraryFacade.updateItemAiMetadata(
          attachment.itemId,
          { ragDocId, ragStatus: 'indexed' },
          scope,
        );
      }
    } catch (err: unknown) {
      this.logger.debug(
        `Non-fatal library propagation skipped for ${fileId}: ${getErrorMessage(err)}`,
      );
    }
  }
}
