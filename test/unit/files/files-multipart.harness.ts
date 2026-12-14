import { BadRequestException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { Job, Queue } from 'bullmq';
import { BlobRepository } from '@/modules/files/repositories/blob.repository';
import { QuotaRepository } from '@/modules/files/repositories/quota.repository';
import { SessionRepository } from '@/modules/files/repositories/session.repository';
import {
  BlobStatus,
  type StorageBlobRecord,
  type UploadSessionRecord,
  UploadSessionStatus,
} from '@/modules/files/types/files.type';

export function createMultipartHarness() {
  const blobs = new Map<string, StorageBlobRecord>();
  const sessions = new Map<string, UploadSessionRecord>();
  const enqueuedJobs: Array<{
    name: string;
    data: unknown;
    opts?: Record<string, unknown>;
  }> = [];
  let usedBytes = 0n;
  let maxBytes = 100n * 1024n * 1024n;

  const blobRepo = fromPartial<BlobRepository>({
    findById: jest.fn(async (id: string) => blobs.get(id) ?? null),
    findByHash: jest.fn(async (hex: string) => {
      for (const blob of blobs.values()) {
        if (blob.contentHashHex === hex) return blob;
      }
      return null;
    }),
    findByStorageKey: jest.fn(async (key: string) => {
      for (const blob of blobs.values()) {
        if (blob.s3Key === key) return blob;
      }
      return null;
    }),
    existsByStorageKey: jest.fn(async (key: string) => {
      for (const blob of blobs.values()) {
        if (blob.s3Key === key) return true;
      }
      return false;
    }),
    create: jest.fn(async (input) => {
      const record: StorageBlobRecord = {
        id: input.id,
        contentHashHex: input.contentHashHex,
        hashAlgorithm: 'SHA256',
        sizeBytes: input.sizeBytes,
        mimeType: input.mimeType,
        checksumVerified: input.checksumVerified,
        s3Key: input.s3Key,
        s3Bucket: input.s3Bucket,
        storageClass: 'STANDARD',
        refCount: input.refCount ?? 1,
        status: input.status ?? BlobStatus.READY,
        createdAt: new Date(),
        tombstoneAt: null,
        claimedAt: null,
      };
      blobs.set(record.id, record);
      return record;
    }),
    incrementRefCount: jest.fn(async (id: string) => {
      const blob = blobs.get(id);
      if (!blob) return null;
      const updated: StorageBlobRecord = {
        ...blob,
        refCount: blob.refCount + 1,
        status: BlobStatus.READY,
      };
      blobs.set(id, updated);
      return updated;
    }),
    hasSpaceAccessToBlob: jest.fn().mockResolvedValue(true),
    promoteStorageLocation: jest.fn(async (input) => {
      const existing = blobs.get(input.blobId);
      if (!existing || existing.s3Key !== input.expectedCurrentKey) {
        return false;
      }
      blobs.set(input.blobId, {
        ...existing,
        s3Key: input.nextStorageKey,
        contentHashHex: input.nextContentHashHex ?? existing.contentHashHex,
        checksumVerified: input.checksumVerified,
      });
      return true;
    }),
    findUnpromotedStagingBlobs: jest.fn(
      async (olderThan: Date, limit: number) =>
        Array.from(blobs.values())
          .filter(
            (b) =>
              b.status === BlobStatus.READY &&
              b.s3Key.startsWith('uploads/staging/') &&
              b.createdAt < olderThan,
          )
          .slice(0, limit),
    ),
  });

  const quotaRepo = fromPartial<QuotaRepository>({
    findBySpaceId: jest.fn(async (spaceId?: string | null) => ({
      spaceId: spaceId ?? 'user-1',
      usedBytes,
      maxBytes,
      updatedAt: new Date(),
    })),
    assertAvailable: jest.fn(async (_spaceId, requiredBytes: bigint) => {
      if (usedBytes + requiredBytes > maxBytes) {
        throw new BadRequestException('Storage quota exceeded');
      }
    }),
    incrementUsage: jest.fn(async (_spaceId, bytes: bigint) => {
      if (usedBytes + bytes > maxBytes) {
        throw new BadRequestException('Storage quota exceeded');
      }
      usedBytes += bytes;
      return usedBytes;
    }),
    decrementUsage: jest.fn(async (_spaceId, bytes: bigint) => {
      usedBytes = usedBytes > bytes ? usedBytes - bytes : 0n;
      return usedBytes;
    }),
  });

  const sessionRepo = fromPartial<SessionRepository>({
    create: jest.fn(async (input) => {
      const totalParts =
        input.totalSize > 0n && input.partSize > 0
          ? Math.max(1, Math.ceil(Number(input.totalSize) / input.partSize))
          : 0;
      const rec: UploadSessionRecord = {
        id: input.id,
        spaceId: input.spaceId,
        userId: input.userId,
        s3UploadId: input.s3UploadId,
        s3Key: input.s3Key,
        filename: input.filename,
        mimeType: input.mimeType,
        totalSize: input.totalSize,
        partSize: input.partSize,
        totalParts,
        expectedHashHex: input.expectedHashHex ?? null,
        parentId: input.parentId ?? null,
        status: UploadSessionStatus.INITIALIZED,
        finalizingAt: null,
        resultBlobId: null,
        expiresAt: input.expiresAt,
        createdAt: new Date(),
        updatedAt: new Date(),
      };
      sessions.set(rec.id, rec);
      return rec;
    }),
    findById: jest.fn(async (id: string) => sessions.get(id) ?? null),
    markStatus: jest.fn(async (id: string, status: UploadSessionStatus) => {
      const existing = sessions.get(id)!;
      const updated = { ...existing, status, updatedAt: new Date() };
      sessions.set(id, updated);
      return updated;
    }),
    markUploadingIfInitialized: jest.fn(async (id: string) => {
      const existing = sessions.get(id);
      if (!existing || existing.status !== UploadSessionStatus.INITIALIZED) {
        return false;
      }
      sessions.set(id, {
        ...existing,
        status: UploadSessionStatus.UPLOADING,
        updatedAt: new Date(),
      });
      return true;
    }),
    claimForFinalizing: jest.fn(async (id: string) => {
      const existing = sessions.get(id);
      if (
        !existing ||
        (existing.status !== UploadSessionStatus.INITIALIZED &&
          existing.status !== UploadSessionStatus.UPLOADING) ||
        existing.expiresAt.getTime() <= Date.now()
      ) {
        return false;
      }
      sessions.set(id, {
        ...existing,
        status: UploadSessionStatus.FINALIZING,
        finalizingAt: new Date(),
        updatedAt: new Date(),
      });
      return true;
    }),
    markCompletedWithBlob: jest.fn(async (id: string, blobId: string) => {
      const existing = sessions.get(id)!;
      const updated: UploadSessionRecord = {
        ...existing,
        status: UploadSessionStatus.COMPLETED,
        resultBlobId: blobId,
        finalizingAt: null,
        updatedAt: new Date(),
      };
      sessions.set(id, updated);
      return updated;
    }),
    releaseFinalizingToUploading: jest.fn(async (id: string) => {
      const existing = sessions.get(id);
      if (!existing || existing.status !== UploadSessionStatus.FINALIZING) {
        return false;
      }
      sessions.set(id, {
        ...existing,
        status: UploadSessionStatus.UPLOADING,
        finalizingAt: null,
        updatedAt: new Date(),
      });
      return true;
    }),
    findStaleFinalizingSessions: jest.fn(
      async (staleBefore: Date, limit: number) =>
        Array.from(sessions.values())
          .filter(
            (s) =>
              s.status === UploadSessionStatus.FINALIZING &&
              s.finalizingAt &&
              s.finalizingAt < staleBefore,
          )
          .slice(0, limit),
    ),
    findExpiredSessions: jest.fn(async (limit: number) =>
      Array.from(sessions.values())
        .filter(
          (s) =>
            (s.status === UploadSessionStatus.INITIALIZED ||
              s.status === UploadSessionStatus.UPLOADING) &&
            s.expiresAt.getTime() <= Date.now(),
        )
        .slice(0, limit),
    ),
  });

  const finalizeCasQueue = fromPartial<Queue>({
    add: jest.fn(
      async (name: string, data: unknown, opts?: Record<string, unknown>) => {
        enqueuedJobs.push({ name, data, opts });
        return fromPartial<Job>({
          id: String(opts?.jobId ?? `${name}-${enqueuedJobs.length}`),
        });
      },
    ),
  });

  return {
    blobs,
    sessions,
    enqueuedJobs,
    finalizeCasQueue,
    blobRepo,
    quotaRepo,
    sessionRepo,
    getUsedBytes: () => usedBytes,
    setMaxBytes: (next: bigint) => {
      maxBytes = next;
    },
  };
}
