/**
 * modules/pages/filestore/filestore.repository.ts
 * Direct @Injectable() Prisma Persistence Repository & Domain Mapper for Pages Binary Filestore.
 */

import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Readable } from 'node:stream';
import { PageFile as PrismaPageFile } from '@prisma/client';
import { PrismaService } from '@/core';
import {
  ensureCanonicalPageId,
  filterRecordsByPageScope,
} from '@/modules/pages/core';
import {
  ContentHasherAdapter,
  LocalDiskBinaryStorageAdapter,
  PlatformBinaryStorageAdapter,
} from '../adapters/filestore.adapters';
import {
  ContentHash,
  PageBinaryAsset,
  StorageKey,
} from '../domain/file.entity';
import { IBinaryStoragePort } from '../domain/filestore.ports';
import {
  assertUploadPathAvailableHelper,
  resolveFilestorePageIdHelper,
  syncFileNodeHelper,
} from '../filestore-node-sync.helper';
import {
  StorageObjectMetadata,
  StorageRangeOptions,
  StorageUploadOptions,
  StreamHashResult,
} from '../types/filestore.types';

export {
  ContentHasherAdapter,
  PlatformBinaryStorageAdapter,
  LocalDiskBinaryStorageAdapter,
};

export class PageBinaryAssetMapper {
  public static toDomain(
    row: PrismaPageFile & { name?: string },
  ): PageBinaryAsset {
    const projectId =
      row.spaceId ?? (row as { projectId?: string }).projectId ?? '';
    return PageBinaryAsset.reconstitute({
      id: row.id,
      projectId,
      pageId: row.pageId ?? null,
      blobId: row.blobId ?? null,
      name: row.lastKnownPath ?? row.name ?? 'unnamed.bin',
      mimeType: row.mimeType,
      sizeBytes: row.sizeBytes,
      hash: ContentHash.create(row.hash),
      storageKey: StorageKey.fromRawKey(row.storageKey),
      bucketName: row.bucketName,
      rev: row.rev,
      deleted: Boolean(row.deletedAt ?? (row as { deleted?: boolean }).deleted),
      deletedAt: row.deletedAt,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    });
  }

  public static toPersistence(entity: PageBinaryAsset): {
    id: string;
    spaceId: string;
    projectId: string;
    pageId?: string | null;
    blobId?: string | null;
    lastKnownPath: string;
    mimeType: string;
    sizeBytes: number;
    hash: string;
    storageKey: string;
    bucketName: string;
    rev: number;
    deleted: boolean;
    deletedAt: Date | null;
  } {
    return {
      id: entity.id,
      spaceId: entity.projectId,
      projectId: entity.projectId,
      ...(entity.pageId ? { pageId: entity.pageId } : {}),
      blobId: entity.blobId,
      lastKnownPath: entity.name,
      mimeType: entity.mimeType,
      sizeBytes: entity.sizeBytes,
      hash: entity.hash.getValue(),
      storageKey: entity.storageKey.getValue(),
      bucketName: entity.bucketName,
      rev: entity.rev,
      deleted: entity.deleted,
      deletedAt: entity.deleted ? (entity.deletedAt ?? new Date()) : null,
    };
  }
}

@Injectable()
export class FilestoreRepository {
  private readonly logger = new Logger(FilestoreRepository.name);
  private readonly storage: IBinaryStoragePort;
  private readonly hasher: ContentHasherAdapter;

  constructor(
    private readonly prisma: PrismaService,
    @Optional() @Inject(IBinaryStoragePort) storage?: IBinaryStoragePort,
    @Optional() hasher?: ContentHasherAdapter,
  ) {
    this.storage = storage ?? new LocalDiskBinaryStorageAdapter();
    this.hasher = hasher ?? new ContentHasherAdapter();
  }

  public hashStream(stream: Readable): Promise<StreamHashResult> {
    return this.hasher.hashStream(stream);
  }

  public buildStorageKey(hash: ContentHash, prefix = 'blobs'): StorageKey {
    return StorageKey.fromHash(hash, prefix);
  }

  public sendStream(
    bucket: string,
    key: string,
    stream: Readable,
    options?: StorageUploadOptions,
  ): Promise<void> {
    return this.storage.sendStream(bucket, key, stream, options);
  }

  public getObjectStream(
    bucket: string,
    key: string,
    range?: StorageRangeOptions,
  ): Promise<Readable> {
    return this.storage.getObjectStream(bucket, key, range);
  }

  public getObjectMetadata(
    bucket: string,
    key: string,
  ): Promise<StorageObjectMetadata> {
    return this.storage.getObjectMetadata(bucket, key);
  }

  public getSignedDownloadUrl(
    bucket: string,
    key: string,
    expiresInSeconds: number,
  ): Promise<string | null> {
    return this.storage.getSignedDownloadUrl(bucket, key, expiresInSeconds);
  }

  public checkObjectExists(bucket: string, key: string): Promise<boolean> {
    return this.storage.checkObjectExists(bucket, key);
  }

  public deleteObject(bucket: string, key: string): Promise<void> {
    return this.storage.deleteObject(bucket, key);
  }

  public async save(
    file: PageBinaryAsset,
    options?: { syncStructureNode?: boolean },
  ): Promise<PageBinaryAsset> {
    const data = PageBinaryAssetMapper.toPersistence(file);
    const effectivePageId = await ensureCanonicalPageId(
      this.prisma,
      data.spaceId,
      data.pageId,
    );

    const upserted = await this.prisma.pageFile.upsert({
      where: { id: data.id },
      create: {
        id: data.id,
        spaceId: data.spaceId,
        pageId: effectivePageId,
        blobId: data.blobId ?? null,
        lastKnownPath: data.lastKnownPath,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        hash: data.hash,
        storageKey: data.storageKey,
        bucketName: data.bucketName,
        rev: data.rev,
        deletedAt: data.deletedAt,
      },
      update: {
        pageId: effectivePageId,
        ...(data.blobId !== undefined ? { blobId: data.blobId } : {}),
        lastKnownPath: data.lastKnownPath,
        mimeType: data.mimeType,
        sizeBytes: data.sizeBytes,
        hash: data.hash,
        storageKey: data.storageKey,
        bucketName: data.bucketName,
        rev: data.rev,
        deletedAt: data.deletedAt,
      },
    });

    if (options?.syncStructureNode !== false) {
      await syncFileNodeHelper(this.prisma, this.logger, {
        ...data,
        pageId: effectivePageId,
      });
    }

    return PageBinaryAssetMapper.toDomain(upserted);
  }

  public assertUploadPathAvailable(
    projectId: string,
    relativePath: string,
    pageId?: string | null,
  ): Promise<void> {
    return assertUploadPathAvailableHelper(
      this.prisma,
      projectId,
      relativePath,
      pageId,
    );
  }

  public resolvePageId(
    projectId: string,
    candidatePageId?: string | null,
  ): Promise<string | undefined> {
    return resolveFilestorePageIdHelper(
      this.prisma,
      projectId,
      candidatePageId,
    );
  }

  public async findByProjectAndId(
    projectId: string,
    id: string,
    pageId?: string | null,
  ): Promise<PageBinaryAsset | null> {
    const trimmedPageId = pageId?.trim() || undefined;
    const record = await this.prisma.pageFile.findFirst({
      where: {
        id,
        spaceId: projectId,
        ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
      },
    });
    return record ? PageBinaryAssetMapper.toDomain(record) : null;
  }

  public async findManyByProjectAndIds(
    projectId: string,
    ids: string[],
  ): Promise<PageBinaryAsset[]> {
    if (!ids.length || !this.prisma?.pageFile?.findMany) return [];
    const records = await this.prisma.pageFile.findMany({
      where: { spaceId: projectId, id: { in: ids } },
    });
    return records.map(PageBinaryAssetMapper.toDomain);
  }

  public async markDeletedIfActive(
    projectId: string,
    fileId: string,
    pageId?: string | null,
  ): Promise<boolean | null> {
    if (!this.prisma?.pageFile?.updateMany) return null;
    const trimmedPageId = pageId?.trim() || undefined;
    const result = await this.prisma.pageFile.updateMany({
      where: {
        id: fileId,
        spaceId: projectId,
        ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
        deletedAt: null,
      },
      data: { deletedAt: new Date() },
    });
    if (result.count > 0 && this.prisma.pageNode?.deleteMany) {
      await this.prisma.pageNode.deleteMany({
        where: { spaceId: projectId, fileId },
      });
    }
    return result.count > 0;
  }

  public async purge(
    projectId: string,
    fileId: string,
    pageId?: string | null,
  ): Promise<boolean> {
    const trimmedPageId = pageId?.trim() || undefined;
    if (this.prisma?.pageNode?.deleteMany) {
      await this.prisma.pageNode.deleteMany({
        where: { spaceId: projectId, fileId },
      });
    }
    if (this.prisma?.pageFile?.deleteMany) {
      const res = await this.prisma.pageFile.deleteMany({
        where: {
          id: fileId,
          spaceId: projectId,
          ...(trimmedPageId ? { pageId: trimmedPageId } : {}),
        },
      });
      return res.count > 0;
    }
    if (this.prisma?.pageFile?.delete) {
      await this.prisma.pageFile.delete({ where: { id: fileId } });
      return true;
    }
    return false;
  }

  public async findByProjectAndName(
    projectId: string,
    name: string,
    pageId?: string | null,
  ): Promise<PageBinaryAsset | null> {
    const effectivePageId = await ensureCanonicalPageId(
      this.prisma,
      projectId,
      pageId,
      { autoCreate: false },
    );
    const record = await this.prisma.pageFile.findFirst({
      where: {
        spaceId: projectId,
        pageId: effectivePageId,
        lastKnownPath: name,
        deletedAt: null,
      },
    });
    return record ? PageBinaryAssetMapper.toDomain(record) : null;
  }

  public async findFileByPathFlexible(
    projectId: string,
    rawPath: string,
    pageId?: string | null,
  ): Promise<PageBinaryAsset | null> {
    const cleanPath = rawPath.replace(/^\//, '').trim();
    const leafName = cleanPath.split('/').pop() || cleanPath;
    const extensions = ['.png', '.jpg', '.jpeg', '.pdf', '.svg', '.eps'];

    const candidates: string[] = [cleanPath];
    if (leafName !== cleanPath) candidates.push(leafName);
    for (const ext of extensions) {
      candidates.push(`${cleanPath}${ext}`);
      if (leafName !== cleanPath) candidates.push(`${leafName}${ext}`);
    }

    const records = await this.prisma.pageFile.findMany({
      where: {
        spaceId: projectId,
        deletedAt: null,
        lastKnownPath: { in: candidates },
      },
    });

    const scopedRecords = pageId
      ? filterRecordsByPageScope(records, pageId, projectId)
      : records;
    if (scopedRecords.length === 0) return null;

    const byPath = new Map<string, PrismaPageFile & { name?: string }>();
    for (const rec of scopedRecords) {
      const key = rec.lastKnownPath ?? (rec as { name?: string }).name;
      if (key && !byPath.has(key)) {
        byPath.set(key, rec);
      }
    }

    for (const candidate of candidates) {
      const match = byPath.get(candidate);
      if (match) {
        return PageBinaryAssetMapper.toDomain(match);
      }
    }

    return PageBinaryAssetMapper.toDomain(scopedRecords[0]);
  }

  public async markRestoredIfDeleted(
    projectId: string,
    fileId: string,
  ): Promise<boolean> {
    if (!this.prisma?.pageFile?.updateMany) return false;
    const result = await this.prisma.pageFile.updateMany({
      where: { id: fileId, spaceId: projectId, deletedAt: { not: null } },
      data: { deletedAt: null },
    });
    return result.count > 0;
  }

  public async listByProject(
    projectId: string,
    includeDeleted = false,
    pageId?: string | null,
  ): Promise<PageBinaryAsset[]> {
    const records = await this.prisma.pageFile.findMany({
      where: {
        spaceId: projectId,
        ...(includeDeleted ? {} : { deletedAt: null }),
      },
      orderBy: { createdAt: 'desc' },
    });
    const scopedRecords = pageId
      ? filterRecordsByPageScope(records, pageId, projectId)
      : records;
    return scopedRecords.map(PageBinaryAssetMapper.toDomain);
  }

  public countReferencesByHash(hash: string): Promise<number> {
    return this.prisma.pageFile.count({ where: { hash } });
  }
}
