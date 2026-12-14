import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'node:stream';
import { PutBucketLifecycleConfigurationCommand } from '@aws-sdk/client-s3';
import {
  BadRequestException,
  ConflictException,
  ExecutionContext,
  ForbiddenException,
  HttpException,
  HttpStatus,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { fromPartial } from '@total-typescript/shoehorn';
import type { Job, Queue } from 'bullmq';
import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  type DistributedLockService,
  type PrismaService,
  RateLimitConfigService,
  type RedisCacheService,
  USER_RATE_LIMIT_KEY,
  UserRateLimitGuard,
  type UserRateLimitRule,
} from '@/core';
import {
  FILE_JOBS,
  MAX_ACTIVE_UPLOAD_SESSIONS_PER_USER,
  PRESIGN_COMPLETE_IDEM_TTL_SECONDS,
  STAGING_DELETE_DELAY_MS,
} from '@/modules/files/files.constant';
import { ContentHash, StorageKey } from '@/modules/files/domain/storage.vo';
import { LocalStorageAdapter } from '@/modules/files/adapters/local.adapter';
import { S3StorageAdapter } from '@/modules/files/adapters/s3.adapter';
import { FilesController } from '@/modules/files/controllers/files.controller';
import { CasProcessor } from '@/modules/files/processors/cas.processor';
import { CleanupProcessor } from '@/modules/files/processors/cleanup.processor';
import { QuotaRepository } from '@/modules/files/repositories/quota.repository';
import { BlobService } from '@/modules/files/services/blob.service';
import { FilesUploadService } from '@/modules/files/services/upload.service';
import {
  BlobStatus,
  type BlobRefRecord,
} from '@/modules/files/types/files.type';
import { createStorageMocks, makeBlobRecord } from './files-storage.harness';

describe('Files CAS Promotion & Orphan GC Lifecycle', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('CAS Promotion, Fast-Finalize & Collision Safety', () => {
    it('promotes verified staging uploads to canonical CAS, isolates >100MB unhashed blobs to blobs/raw/, and rejects CAS poisoning', async () => {
      const { adapter, blobRepo, blobService } = createStorageMocks();

      const payload = Buffer.from('%PDF-1.7 canonical promotion payload');
      const shaHex = crypto.createHash('sha256').update(payload).digest('hex');
      const stagingKey = 'uploads/staging/u1/file.pdf';
      const canonicalKey = `blobs/${shaHex.slice(0, 2)}/${shaHex.slice(2, 4)}/${shaHex}`;

      const promoted = await blobService.registerUploadedObject({
        storageKey: stagingKey,
        sizeBytes: BigInt(payload.length),
        contentHashHex: shaHex,
      });
      expect(promoted.isDeduplicated).toBe(false);
      expect(promoted.blob.s3Key).toBe(canonicalKey);
      expect(adapter.copy).toHaveBeenCalledWith(stagingKey, canonicalKey);
      expect(adapter.delete).toHaveBeenCalledWith(stagingKey);

      const largeUnhashed = await blobService.registerUploadedObject({
        storageKey: 'uploads/staging/multipart/sess-150mb/payload.bin',
        sizeBytes: 150n * 1024n * 1024n,
        contentHashHex: 'a'.repeat(64),
        mimeType: 'application/zip',
        checksumVerified: false,
      });
      expect(largeUnhashed.blob.checksumVerified).toBe(false);
      expect(largeUnhashed.blob.s3Key).toMatch(/^blobs\/raw\/[a-z0-9]{2}\//);

      // CAS poisoning defense: stream SHA-256 mismatch
      const actualBytes = Buffer.from('%PDF-1.7 actual payload bytes');
      adapter.getStream.mockResolvedValue({
        stream: Readable.from([actualBytes]),
        contentLength: actualBytes.length,
      });
      const poisonKey = 'uploads/staging/attacker/poison.pdf';
      blobRepo.create.mockClear();

      await expect(
        blobService.registerUploadedObject({
          storageKey: poisonKey,
          sizeBytes: BigInt(actualBytes.length),
          contentHashHex: 'f'.repeat(64),
          mimeType: 'application/pdf',
        }),
      ).rejects.toThrow('Content hash mismatch');
      expect(adapter.delete).toHaveBeenCalledWith(poisonKey);
      expect(blobRepo.create).not.toHaveBeenCalled();
    });

    it('isolates post-facto P2002 hash collisions into blobs/raw without deleting winner CAS key and guards delayed delete', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-cas-col-'));
      try {
        const localAdapter = new LocalStorageAdapter(tempDir);
        const { blobs, blobRepo } = createStorageMocks();
        const enqueuedJobs: Array<{
          name: string;
          data: unknown;
          opts?: Record<string, unknown>;
        }> = [];
        const finalizeCasQueue = fromPartial<Queue>({
          add: jest.fn(
            async (
              name: string,
              data: unknown,
              opts?: Record<string, unknown>,
            ) => {
              enqueuedJobs.push({ name, data, opts });
              return fromPartial<Job>({ id: `${name}-${enqueuedJobs.length}` });
            },
          ),
        });

        const blobService = new BlobService(localAdapter, blobRepo);
        const casProcessor = new CasProcessor(
          localAdapter,
          blobService,
          blobRepo,
          finalizeCasQueue,
        );

        const payload = Buffer.from('%PDF-1.7\nidentical-concurrent-upload');
        const shaHex = ContentHash.fromBuffer(payload).toHex();
        const winnerCanonicalKey = StorageKey.forBlob(shaHex).value();

        const key1 = 'uploads/staging/u1/copy1.pdf';
        const key2 = 'uploads/staging/u2/copy2.pdf';
        await localAdapter.put(key1, payload);
        await localAdapter.put(key2, payload);

        const fast1 = await blobService.registerStagingObjectFast({
          storageKey: key1,
          sizeBytes: BigInt(payload.length),
          mimeType: 'application/pdf',
          checksumVerified: false,
        });
        expect(fast1.needsAsyncPromotion).toBe(true);

        const fast2 = await blobService.registerStagingObjectFast({
          storageKey: key2,
          sizeBytes: BigInt(payload.length),
          mimeType: 'application/pdf',
          checksumVerified: false,
        });

        await casProcessor.process(
          fromPartial<Job>({
            id: 'promote-1',
            name: FILE_JOBS.PROMOTE_CAS,
            data: { blobId: fast1.blob.id, stagingKey: key1 },
          }),
        );
        expect(blobs.get(fast1.blob.id)?.s3Key).toBe(winnerCanonicalKey);

        // Simulate P2002 race on blob 2
        blobRepo.findByHash.mockResolvedValueOnce(null);
        const originalPromote = blobRepo.promoteStorageLocation;
        blobRepo.promoteStorageLocation = jest
          .fn()
          .mockRejectedValueOnce({ code: 'P2002' })
          .mockImplementationOnce(originalPromote);

        const collisionRes = (await casProcessor.process(
          fromPartial<Job>({
            id: 'promote-2',
            name: FILE_JOBS.PROMOTE_CAS,
            data: { blobId: fast2.blob.id, stagingKey: key2 },
          }),
        )) as { promoted: boolean; isolated: boolean; finalKey?: string };

        const expectedIsolatedKey = StorageKey.forUnhashedBlob(
          fast2.blob.id,
        ).value();
        expect(collisionRes).toMatchObject({
          promoted: true,
          isolated: true,
          finalKey: expectedIsolatedKey,
        });
        expect(await localAdapter.exists(winnerCanonicalKey)).toBe(true);
        expect(await localAdapter.exists(expectedIsolatedKey)).toBe(true);

        const delJobs = enqueuedJobs.filter(
          (j) => j.name === FILE_JOBS.DELETE_STAGING,
        );
        expect(delJobs[1]?.opts?.delay).toBe(STAGING_DELETE_DELAY_MS);

        // Delayed delete refuses while a DB blob still references staging key
        const unpromotedKey = 'uploads/staging/u3/still-referenced.pdf';
        await localAdapter.put(unpromotedKey, payload);
        await blobService.registerStagingObjectFast({
          storageKey: unpromotedKey,
          sizeBytes: BigInt(payload.length),
          checksumVerified: false,
        });

        await expect(
          casProcessor.process(
            fromPartial<Job>({
              id: 'del-guard-1',
              name: FILE_JOBS.DELETE_STAGING,
              data: { storageKey: unpromotedKey },
            }),
          ),
        ).resolves.toBe(false);
        expect(await localAdapter.exists(unpromotedKey)).toBe(true);

        await expect(
          casProcessor.process(
            fromPartial<Job>({
              id: 'del-ok-2',
              name: FILE_JOBS.DELETE_STAGING,
              data: { storageKey: key2 },
            }),
          ),
        ).resolves.toBe(true);
        expect(await localAdapter.exists(key2)).toBe(false);
      } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      }
    });
  });

  describe('Orphan GC, S3 R2 Lifecycle & Maintenance Dispatch', () => {
    const originalBootstrapEnv = process.env.FILES_BOOTSTRAP_LIFECYCLE;

    afterEach(() => {
      if (originalBootstrapEnv === undefined) {
        delete process.env.FILES_BOOTSTRAP_LIFECYCLE;
      } else {
        process.env.FILES_BOOTSTRAP_LIFECYCLE = originalBootstrapEnv;
      }
    });

    it('purges orphan blobs + derivative thumbnails in batches and restores claimed lease if physical delete fails', async () => {
      const { adapter, blobRepo, blobService } = createStorageMocks();
      const hash1 = ContentHash.fromBuffer(Buffer.from('gc-batch-1')).toHex();
      const hash2 = ContentHash.fromBuffer(Buffer.from('gc-batch-2')).toHex();
      const blob1 = makeBlobRecord({
        id: 'gc-1',
        contentHashHex: hash1,
        status: BlobStatus.DELETED,
        refCount: 0,
      });
      const blob2 = makeBlobRecord({
        id: 'gc-2',
        contentHashHex: hash2,
        status: BlobStatus.DELETED,
        refCount: 0,
      });

      blobRepo.reclaimStuckClaims.mockResolvedValueOnce(1);
      blobRepo.claimOrphanBlobsBatch
        .mockResolvedValueOnce([blob1, blob2])
        .mockResolvedValueOnce([]);

      expect(await blobService.reclaimOrphanBlobs(2, { maxBatches: 3 })).toBe(
        2,
      );
      expect(adapter.deleteMany).toHaveBeenCalledWith(
        expect.arrayContaining([
          blob1.s3Key,
          StorageKey.forDerivative(hash1, 'thumb').value(),
          'thumbnails/gc-1.webp',
          blob2.s3Key,
          StorageKey.forDerivative(hash2, 'thumb').value(),
          'thumbnails/gc-2.webp',
        ]),
      );
      expect(blobRepo.deleteMany).toHaveBeenCalledWith(['gc-1', 'gc-2']);

      // Fallback single-blob error restores claim without deleting DB row
      const errBlob = makeBlobRecord({
        id: 'blob-err-1',
        contentHashHex: ContentHash.fromBuffer(Buffer.from('err')).toHex(),
        status: BlobStatus.DELETED,
        refCount: 0,
      });
      adapter.deleteMany.mockRejectedValueOnce(new Error('Batch failed'));
      adapter.delete.mockRejectedValueOnce(new Error('S3 timeout'));
      blobRepo.claimOrphanBlobsBatch.mockResolvedValueOnce([errBlob]);
      blobRepo.delete.mockClear();

      expect(await blobService.reclaimOrphanBlobs(10)).toBe(0);
      expect(blobRepo.restoreClaimedBlob).toHaveBeenCalledWith('blob-err-1');
      expect(blobRepo.delete).not.toHaveBeenCalled();
    });

    it('configures R2-compatible lifecycle rules, binds x-amz-checksum-sha256 on S3 presign, and dispatches CleanupProcessor jobs', async () => {
      const s3 = new S3StorageAdapter({
        endpoint: 'https://acc123.r2.cloudflarestorage.com',
        region: 'auto',
        bucket: 'flux',
        credentials: { accessKeyId: 'k', secretAccessKey: 's' },
      });

      const sha256Base64 = Buffer.from('a'.repeat(64), 'hex').toString(
        'base64',
      );
      const signedUrl = await s3.getPresignedUploadUrl(
        'uploads/staging/u1/paper.pdf',
        {
          mimeType: 'application/pdf',
          sizeBytes: 1234,
          checksumSha256Base64: sha256Base64,
        },
      );
      expect(signedUrl).toContain('x-amz-checksum-sha256=');

      const mockSend = jest
        .fn()
        .mockResolvedValueOnce({})
        .mockResolvedValueOnce({
          ContentLength: 1234,
          ContentType: 'application/pdf',
          ChecksumSHA256: sha256Base64,
          LastModified: new Date(),
        });
      (s3 as unknown as { client: { send: jest.Mock } }).client = {
        send: mockSend,
      };

      await s3.applyLifecycleRules();
      const lifecycleCmd = mockSend.mock
        .calls[0]?.[0] as PutBucketLifecycleConfigurationCommand;
      const rules = lifecycleCmd.input.LifecycleConfiguration?.Rules ?? [];
      const allTransitions = rules.flatMap((r) => r.Transitions ?? []);
      expect(
        allTransitions.some(
          (t) =>
            t.StorageClass === 'GLACIER' || t.StorageClass === 'DEEP_ARCHIVE',
        ),
      ).toBe(false);

      const meta = await s3.stat('uploads/staging/u1/paper.pdf');
      expect(meta.checksumSha256).toBe(sha256Base64);

      const { adapter } = createStorageMocks();
      const mockQueue = fromPartial<Queue>({
        on: jest.fn(),
        upsertJobScheduler: jest.fn().mockResolvedValue({}),
      });
      const processor = new CleanupProcessor(
        adapter,
        fromPartial<BlobService>({
          reclaimOrphanBlobs: jest.fn().mockResolvedValue(4),
        }),
        fromPartial<FilesUploadService>({
          cleanupExpiredSessions: jest.fn().mockResolvedValue(3),
          recoverStaleFinalizingSessions: jest.fn().mockResolvedValue(2),
          sweepUnpromotedStagingBlobs: jest.fn().mockResolvedValue(5),
        }),
        fromPartial<QuotaRepository>({
          reconcileSpaceQuotas: jest.fn().mockResolvedValue(2),
        }),
        mockQueue,
      );

      process.env.FILES_BOOTSTRAP_LIFECYCLE = 'false';
      await processor.onApplicationBootstrap();
      expect(adapter.applyLifecycleRules).not.toHaveBeenCalled();

      delete process.env.FILES_BOOTSTRAP_LIFECYCLE;
      await processor.onApplicationBootstrap();
      expect(adapter.applyLifecycleRules).toHaveBeenCalledTimes(1);
      expect(mockQueue.upsertJobScheduler).toHaveBeenCalledTimes(5);

      await expect(
        processor.process(
          fromPartial<Job>({ name: FILE_JOBS.CLEANUP_SESSIONS }),
        ),
      ).resolves.toBe(3);
      await expect(
        processor.process(fromPartial<Job>({ name: FILE_JOBS.RECLAIM_BLOBS })),
      ).resolves.toBe(4);
      await expect(
        processor.process(
          fromPartial<Job>({ name: FILE_JOBS.RECONCILE_QUOTAS }),
        ),
      ).resolves.toBe(2);
      await expect(
        processor.process(fromPartial<Job>({ name: FILE_JOBS.RECOVER_STALE })),
      ).resolves.toBe(2);
      await expect(
        processor.process(fromPartial<Job>({ name: FILE_JOBS.SWEEP_STAGING })),
      ).resolves.toBe(5);
      await expect(
        processor.process(fromPartial<Job>({ name: 'unknown-job' })),
      ).resolves.toBeNull();
    });
  });
});
