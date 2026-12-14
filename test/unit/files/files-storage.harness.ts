import { BadRequestException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { DEFAULT_STORAGE_QUOTA_BYTES } from '@/modules/files/files.constant';
import { StorageKey } from '@/modules/files/domain/storage.vo';
import { FilesFacade } from '@/modules/files/files.facade';
import { BlobRepository } from '@/modules/files/repositories/blob.repository';
import { QuotaRepository } from '@/modules/files/repositories/quota.repository';
import { SessionRepository } from '@/modules/files/repositories/session.repository';
import { FileAccessService } from '@/modules/files/services/access.service';
import { BlobService } from '@/modules/files/services/blob.service';
import { FilesUploadService } from '@/modules/files/services/upload.service';
import type { IStorageAdapter } from '@/modules/files/types/adapter.type';
import {
  BlobStatus,
  type StorageBlobRecord,
  type StorageQuotaRecord,
} from '@/modules/files/types/files.type';

export function makeBlobRecord(
  overrides: Partial<StorageBlobRecord> & {
    id: string;
    contentHashHex: string;
  },
): StorageBlobRecord {
  return {
    hashAlgorithm: 'SHA256',
    sizeBytes: 128n,
    mimeType: 'application/octet-stream',
    checksumVerified: true,
    s3Key: StorageKey.forBlob(overrides.contentHashHex).value(),
    s3Bucket: 'flux',
    storageClass: 'STANDARD',
    refCount: 1,
    status: BlobStatus.READY,
    createdAt: new Date(),
    tombstoneAt: null,
    claimedAt: null,
    ...overrides,
  };
}

export function createStorageMocks(quota: StorageQuotaRecord | null = null) {
  const blobs = new Map<string, StorageBlobRecord>();

  const adapter: jest.Mocked<IStorageAdapter> = {
    put: jest.fn().mockResolvedValue(undefined),
    getStream: jest.fn(),
    stat: jest.fn(),
    delete: jest.fn().mockResolvedValue(undefined),
    deleteMany: jest.fn().mockResolvedValue(undefined),
    exists: jest.fn().mockResolvedValue(true),
    copy: jest.fn().mockResolvedValue(undefined),
    getPresignedUploadUrl: jest.fn().mockResolvedValue('https://signed/put'),
    getPresignedDownloadUrl: jest.fn().mockResolvedValue('https://signed/get'),
    initiateMultipartUpload: jest.fn().mockResolvedValue({ uploadId: 'mpu-1' }),
    getPresignedPartUploadUrl: jest
      .fn()
      .mockResolvedValue('https://signed/part'),
    completeMultipartUpload: jest.fn().mockResolvedValue({ eTag: 'etag-1' }),
    abortMultipartUpload: jest.fn().mockResolvedValue(undefined),
    listUploadedParts: jest.fn().mockResolvedValue([]),
    applyLifecycleRules: jest.fn().mockResolvedValue(undefined),
    getLifecycleRules: jest.fn().mockResolvedValue(null),
  };

  const blobRepo = fromPartial<jest.Mocked<BlobRepository>>({
    findById: jest.fn(async (id: string) => blobs.get(id) ?? null),
    findByHash: jest.fn(async (hex: string) => {
      for (const b of blobs.values()) {
        if (b.contentHashHex === hex) return b;
      }
      return null;
    }),
    findByStorageKey: jest.fn(async (key: string) => {
      for (const b of blobs.values()) {
        if (b.s3Key === key) return b;
      }
      return null;
    }),
    existsByStorageKey: jest.fn(async (key: string) => {
      for (const b of blobs.values()) {
        if (b.s3Key === key) return true;
      }
      return false;
    }),
    create: jest.fn(async (input) => {
      const rec = makeBlobRecord({
        id: input.id,
        contentHashHex: input.contentHashHex,
        sizeBytes: input.sizeBytes,
        mimeType: input.mimeType,
        checksumVerified: input.checksumVerified,
        s3Key: input.s3Key,
        s3Bucket: input.s3Bucket,
        status: input.status ?? BlobStatus.READY,
        refCount: input.refCount ?? 1,
      });
      blobs.set(rec.id, rec);
      return rec;
    }),
    delete: jest.fn(async (id: string) => {
      blobs.delete(id);
    }),
    deleteMany: jest.fn().mockResolvedValue(undefined),
    incrementRefCount: jest.fn(async (id: string) => {
      const b = blobs.get(id);
      if (!b) return null;
      const updated = { ...b, refCount: b.refCount + 1 };
      blobs.set(id, updated);
      return updated;
    }),
    decrementRefCount: jest.fn().mockResolvedValue(null),
    reclaimStuckClaims: jest.fn().mockResolvedValue(0),
    claimOrphanBlobsBatch: jest.fn().mockResolvedValue([]),
    restoreClaimedBlob: jest.fn().mockResolvedValue(undefined),
    hasSpaceAccessToBlob: jest.fn().mockResolvedValue(true),
    hasUserAccessToSpace: jest.fn().mockResolvedValue(true),
    hasUserAccessToBlob: jest.fn().mockResolvedValue(true),
    attachRef: jest.fn(),
    detachRef: jest.fn(),
    existsInSpace: jest.fn().mockResolvedValue(false),
    promoteStorageLocation: jest.fn(async (input) => {
      const existing = blobs.get(input.blobId);
      if (!existing || existing.s3Key !== input.expectedCurrentKey)
        return false;
      blobs.set(input.blobId, {
        ...existing,
        s3Key: input.nextStorageKey,
        contentHashHex: input.nextContentHashHex ?? existing.contentHashHex,
        checksumVerified: input.checksumVerified,
      });
      return true;
    }),
  });

  const quotaRepo = fromPartial<jest.Mocked<QuotaRepository>>({
    findBySpaceId: jest.fn().mockResolvedValue(quota),
    assertAvailable: jest.fn(async (_spaceId, requiredBytes: bigint) => {
      const maxBytes = quota ? quota.maxBytes : DEFAULT_STORAGE_QUOTA_BYTES;
      const usedBytes = quota ? quota.usedBytes : 0n;
      if (usedBytes + requiredBytes > maxBytes) {
        throw new BadRequestException('Storage quota exceeded');
      }
    }),
    incrementUsage: jest.fn().mockResolvedValue(0n),
    decrementUsage: jest.fn().mockResolvedValue(0n),
    reconcileSpaceQuotas: jest.fn().mockResolvedValue(0),
  });

  const sessionRepo = fromPartial<jest.Mocked<SessionRepository>>({
    findById: jest.fn().mockResolvedValue(null),
    create: jest.fn(async (s) => fromPartial(s)),
    markStatus: jest.fn(async (id, status) => fromPartial({ id, status })),
    markUploadingIfInitialized: jest.fn().mockResolvedValue(true),
    findExpiredSessions: jest.fn().mockResolvedValue([]),
  });

  const blobService = new BlobService(adapter, blobRepo);
  const uploadService = new FilesUploadService(
    adapter,
    blobService,
    blobRepo,
    quotaRepo,
    sessionRepo,
  );
  const accessService = new FileAccessService(blobRepo);
  const facade = new FilesFacade(
    adapter,
    blobService,
    blobRepo,
    quotaRepo,
    uploadService,
    undefined,
    accessService,
  );

  return {
    blobs,
    adapter,
    blobRepo,
    quotaRepo,
    sessionRepo,
    blobService,
    uploadService,
    accessService,
    facade,
  };
}
