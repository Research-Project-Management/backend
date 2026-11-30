/**
 * modules/pages/filestore/filestore.service.ts
 * Deep Module Service for Pages Binary Filestore.
 * Consolidates Content-Addressable Storage (CAS) upload, byte-range streaming,
 * metadata queries, signed URLs, and reference-counted deletion.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Readable } from 'node:stream';
import { isUuid } from '@/core';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { FILES_PORT } from '@/modules/files/files.constant';
import { NodePathVo } from '@/modules/pages/core';
import { ByteRange, PageBinaryAsset } from './domain/file.entity';
import {
  FileNotFoundException,
  MAX_FILE_SIZE_BYTES,
  StorageQuotaExceededException,
} from './domain/filestore.errors';
import { FilestoreRepository } from './filestore.repository';
import {
  type FilestoreCasContext,
  applyUploadQuotaDelta,
  purgeFileAndReleaseCasHelper,
  reclaimDeletedFilesQuotaAndBlobsHelper,
  resolveOrRegisterCasBlob,
  rollbackUploadQuotaAndBlob,
} from './services/filestore-cas-quota.helper';
import {
  GetFileHeadOutput,
  StorageObjectMetadata,
  StreamPageBinaryAssetOutput,
} from './types/filestore.types';

@Injectable()
export class FilestoreService {
  private readonly logger = new Logger(FilestoreService.name);

  constructor(
    private readonly repository: FilestoreRepository,
    @Optional() private readonly eventEmitter?: EventEmitter2,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  private get casContext(): FilestoreCasContext {
    return {
      logger: this.logger,
      repository: this.repository,
      filesPort: this.filesPort,
      eventEmitter: this.eventEmitter,
    };
  }

  public async openReadStream(
    projectId: string,
    fileId: string,
  ): Promise<{ file: PageBinaryAsset; stream: Readable }> {
    const result = await this.streamFile(projectId, fileId);
    return { file: result.file, stream: result.stream };
  }

  public async streamFile(
    projectId: string,
    fileId: string,
    rangeHeader?: string,
    pageId?: string | null,
  ): Promise<StreamPageBinaryAssetOutput> {
    const file = await this.repository.findByProjectAndId(
      projectId,
      fileId,
      pageId,
    );
    if (!file || file.deleted) {
      throw new FileNotFoundException(fileId, projectId);
    }

    const byteRange = ByteRange.parse(rangeHeader, file.sizeBytes);
    const rangeOpts = byteRange
      ? { start: byteRange.start, end: byteRange.end }
      : undefined;

    const stream = await this.repository.getObjectStream(
      file.bucketName,
      file.storageKey.getValue(),
      rangeOpts,
    );

    return {
      file,
      stream,
      byteRange,
      isPartialContent: byteRange !== null,
      contentLength: byteRange ? byteRange.contentLength : file.sizeBytes,
    };
  }

  public async uploadFileFromBuffer(
    projectId: string,
    name: string,
    buffer: Buffer,
    mimeType?: string,
    options?: { syncStructureNode?: boolean; pageId?: string | null },
  ): Promise<PageBinaryAsset> {
    return this.uploadFileFromStream(
      projectId,
      name,
      Readable.from(buffer),
      mimeType,
      'manuscript-files',
      {
        syncStructureNode: options?.syncStructureNode ?? true,
        pageId: options?.pageId,
      },
    );
  }

  public async uploadFileFromStream(
    projectId: string,
    name: string,
    stream: Readable,
    mimeType?: string,
    bucketName = 'manuscript-files',
    options?: { syncStructureNode?: boolean; pageId?: string | null },
  ): Promise<PageBinaryAsset> {
    const sanitizedName = PageBinaryAsset.sanitizeFilename(name);

    const candidatePageId = options?.pageId?.trim() || undefined;
    const validCandidatePageId =
      candidatePageId && isUuid(candidatePageId) ? candidatePageId : undefined;
    let effectivePageId = validCandidatePageId;
    if (typeof this.repository.resolvePageId === 'function') {
      effectivePageId = await this.repository.resolvePageId(
        projectId,
        validCandidatePageId,
      );
    }

    const { contentHash, sha256Hex, sizeBytes, dataStream } =
      await this.repository.hashStream(stream);

    let quotaDeltaApplied = 0n;
    let existing: PageBinaryAsset | null = null;
    let acquiredNewBlobId: string | null = null;
    let saved!: PageBinaryAsset;

    try {
      if (sizeBytes > MAX_FILE_SIZE_BYTES) {
        throw new StorageQuotaExceededException(sizeBytes, MAX_FILE_SIZE_BYTES);
      }

      if (
        options?.syncStructureNode !== false &&
        typeof this.repository.assertUploadPathAvailable === 'function'
      ) {
        await this.repository.assertUploadPathAvailable(
          projectId,
          sanitizedName,
          effectivePageId,
        );
      }

      existing = await this.repository.findByProjectAndName(
        projectId,
        sanitizedName,
        effectivePageId,
      );

      quotaDeltaApplied = await applyUploadQuotaDelta(
        this.filesPort,
        projectId,
        sizeBytes,
        existing?.sizeBytes ?? 0,
      );

      const casResolved = await resolveOrRegisterCasBlob(this.casContext, {
        projectId,
        sanitizedName,
        bucketName,
        mimeType,
        sizeBytes,
        contentHash,
        sha256Hex,
        dataStream,
        existing,
      });
      acquiredNewBlobId = casResolved.acquiredNewBlobId;
      const { storageKey, resolvedBlobId } = casResolved;

      const targetPageId = effectivePageId ?? existing?.pageId ?? null;
      const fileEntity = PageBinaryAsset.reconstitute({
        id:
          existing?.id ??
          PageBinaryAsset.create({
            projectId,
            pageId: targetPageId,
            blobId: resolvedBlobId,
            name: sanitizedName,
            mimeType: mimeType || 'application/octet-stream',
            sizeBytes,
            hash: contentHash,
            storageKey,
            bucketName,
          }).id,
        projectId,
        pageId: targetPageId,
        blobId: resolvedBlobId,
        name: sanitizedName,
        mimeType: mimeType || 'application/octet-stream',
        sizeBytes,
        hash: contentHash,
        storageKey,
        bucketName,
        rev: existing ? existing.rev + 1 : 0,
        deleted: false,
        deletedAt: null,
        createdAt: existing?.createdAt ?? new Date(),
        updatedAt: new Date(),
      });

      saved = await this.repository.save(fileEntity, options);

      if (
        existing?.blobId &&
        resolvedBlobId &&
        existing.blobId !== resolvedBlobId &&
        typeof this.filesPort?.releaseBlob === 'function'
      ) {
        await this.filesPort
          .releaseBlob(existing.blobId)
          .catch((err: unknown) => {
            this.logger.warn(
              `[CAS Ledger] Failed to release overwritten blob '${existing?.blobId}': ${(err as Error).message}`,
            );
          });
      }
    } catch (err) {
      await rollbackUploadQuotaAndBlob(
        this.filesPort,
        projectId,
        quotaDeltaApplied,
        acquiredNewBlobId,
        existing?.blobId,
      );
      throw err;
    } finally {
      dataStream.destroy();
    }

    if (options?.syncStructureNode !== false) {
      const parsedPath = NodePathVo.parse(
        saved.name || 'unnamed.bin',
        'unnamed.bin',
      );
      this.eventEmitter?.emit('pages.file-tree.change', {
        projectId,
        change: {
          action: 'create',
          node: {
            id: saved.id,
            fileId: saved.id,
            ...(saved.pageId ? { pageId: saved.pageId } : {}),
            name: parsedPath.leafName,
            path: parsedPath.normalizedPath,
          },
        },
      });
    }

    return saved;
  }

  public async getFileHead(
    projectId: string,
    fileId: string,
    pageId?: string | null,
  ): Promise<GetFileHeadOutput> {
    const file = await this.repository.findByProjectAndId(
      projectId,
      fileId,
      pageId,
    );
    if (!file || file.deleted) {
      throw new FileNotFoundException(fileId, projectId);
    }

    let storageMetadata: StorageObjectMetadata | undefined;
    try {
      storageMetadata = await this.repository.getObjectMetadata?.(
        file.bucketName,
        file.storageKey.getValue(),
      );
    } catch (err: unknown) {
      // Storage metadata optional; file entity sizeBytes is authoritative
      void err;
    }

    return { file, storageMetadata };
  }

  public async getFileMetadata(
    projectId: string,
    fileId: string,
  ): Promise<PageBinaryAsset> {
    const result = await this.getFileHead(projectId, fileId);
    return result.file;
  }

  public listFiles(
    projectId: string,
    includeDeleted = false,
    pageId?: string | null,
  ): Promise<PageBinaryAsset[]> {
    return this.repository.listByProject(projectId, includeDeleted, pageId);
  }

  public findByProjectAndName(
    projectId: string,
    name: string,
    pageId?: string | null,
  ): Promise<PageBinaryAsset | null> {
    return this.repository.findByProjectAndName(projectId, name, pageId);
  }

  public findFileByPathFlexible(
    projectId: string,
    rawPath: string,
    pageId?: string | null,
  ): Promise<PageBinaryAsset | null> {
    return this.repository.findFileByPathFlexible(projectId, rawPath, pageId);
  }

  public async deleteFile(
    projectId: string,
    fileId: string,
    permanent = false,
    pageId?: string | null,
  ): Promise<void> {
    const file = await this.repository.findByProjectAndId(
      projectId,
      fileId,
      pageId,
    );
    if (!file || (!permanent && file.deleted)) {
      throw new FileNotFoundException(fileId, projectId);
    }

    if (!permanent) {
      const atomicDeleteResult =
        typeof this.repository.markDeletedIfActive === 'function'
          ? await this.repository.markDeletedIfActive(projectId, fileId, pageId)
          : null;

      if (atomicDeleteResult === false) {
        throw new FileNotFoundException(fileId, projectId);
      }
      if (atomicDeleteResult === true) {
        file.markDeleted();
      } else {
        file.markDeleted();
        await this.repository.save(file);
      }

      this.eventEmitter?.emit('pages.file-tree.change', {
        projectId,
        change: { action: 'delete', node: { id: fileId, fileId } },
      });
      return;
    }

    await purgeFileAndReleaseCasHelper(
      this.casContext,
      projectId,
      fileId,
      file,
      pageId,
    );
  }

  public reclaimDeletedFilesQuotaAndBlobs(
    projectId: string,
    fileIds: string[],
    deletedNodes?: Array<{
      fileId?: string | null;
      blobId?: string | null;
      sizeBytes?: number;
      hash?: string | null;
    }>,
  ): Promise<void> {
    return reclaimDeletedFilesQuotaAndBlobsHelper(
      this.casContext,
      projectId,
      fileIds,
      deletedNodes,
    );
  }

  public async restoreFile(
    projectId: string,
    fileId: string,
  ): Promise<boolean> {
    const file = await this.repository.findByProjectAndId(projectId, fileId);
    if (!file) return false;
    if (!file.deleted) return true;

    if (typeof this.repository.markRestoredIfDeleted === 'function') {
      const wonAtomicRestore = await this.repository.markRestoredIfDeleted(
        projectId,
        fileId,
      );
      if (!wonAtomicRestore) return true;
      file.restore();
    } else {
      file.restore();
      await this.repository.save(file);
    }
    return true;
  }

  public async getSignedUrl(
    projectId: string,
    fileId: string,
    expiresIn = 3600,
    pageId?: string | null,
  ): Promise<string | null> {
    const file = await this.repository.findByProjectAndId(
      projectId,
      fileId,
      pageId,
    );
    if (!file || file.deleted) {
      throw new FileNotFoundException(fileId, projectId);
    }

    const signedUrl = await this.repository.getSignedDownloadUrl(
      file.bucketName,
      file.storageKey.getValue(),
      expiresIn,
    );
    return signedUrl || `/api/v1/pages/spaces/${projectId}/files/${file.id}`;
  }
}
