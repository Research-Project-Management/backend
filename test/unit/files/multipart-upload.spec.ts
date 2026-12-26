import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { FastifyRequest } from 'fastify';
import type { Job } from 'bullmq';
import {
  FILE_JOBS,
  MIN_MULTIPART_PART_SIZE_BYTES,
  MULTIPART_LARGE_PART_SIZE_BYTES,
  MULTIPART_MEDIUM_PART_SIZE_BYTES,
  STALE_FINALIZING_LEASE_MINUTES,
  STAGING_DELETE_DELAY_MS,
} from '@/modules/files/files.constant';
import { ContentHash, StorageKey } from '@/modules/files/domain/storage.vo';
import { LocalStorageAdapter } from '@/modules/files/adapters/local.adapter';
import { FilesController } from '@/modules/files/controllers/files.controller';
import { LocalFilesController } from '@/modules/files/controllers/local.controller';
import { FilesFacade } from '@/modules/files/files.facade';
import { CasProcessor } from '@/modules/files/processors/cas.processor';
import { BlobService } from '@/modules/files/services/blob.service';
import { FilesUploadService } from '@/modules/files/services/upload.service';
import {
  BlobStatus,
  UploadSessionStatus,
} from '@/modules/files/types/files.type';
import { createMultipartHarness } from './files-multipart.harness';

describe('Files Multipart Upload & Recovery', () => {
  let tempDir: string;
  let localAdapter: LocalStorageAdapter;
  let uploadService: FilesUploadService;
  let controller: FilesController;
  let casProcessor: CasProcessor;
  let harness: ReturnType<typeof createMultipartHarness>;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-files-mpu-'));
    localAdapter = new LocalStorageAdapter(tempDir);
    harness = createMultipartHarness();

    const blobService = new BlobService(localAdapter, harness.blobRepo);
    uploadService = new FilesUploadService(
      localAdapter,
      blobService,
      harness.blobRepo,
      harness.quotaRepo,
      harness.sessionRepo,
      harness.finalizeCasQueue,
    );
    casProcessor = new CasProcessor(
      localAdapter,
      blobService,
      harness.blobRepo,
      harness.finalizeCasQueue,
    );
    const facade = new FilesFacade(
      localAdapter,
      blobService,
      harness.blobRepo,
      harness.quotaRepo,
      uploadService,
    );
    controller = new FilesController(facade);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await fs.promises.rm(tempDir, { recursive: true, force: true });
  });

  describe('Multipart lifecycle & CAS promotion', () => {
    it('initiates, signs part URLs, assembles chunks, promotes CAS blob, and cleans staging after delay', async () => {
      const fullPayload = Buffer.from('%PDF-1.7\npart-one-part-two-content');
      const shaHex = crypto
        .createHash('sha256')
        .update(fullPayload)
        .digest('hex');

      const initRes = await controller.initiateMultipart('user-1', {
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'research-paper.pdf',
        mimeType: 'application/pdf',
        totalSize: fullPayload.length,
      });

      expect(initRes.deduplicated).toBe(false);
      expect(initRes.uploadId).toMatch(/^local-mpu-/);

      const getUrlRes = await controller.getMultipartPartUrl(
        'user-1',
        initRes.sessionId,
        '1',
      );
      expect(getUrlRes.partNumber).toBe(1);
      expect(getUrlRes.uploadUrl).toContain('/api/v1/files/local-upload-part');

      const uploadedPart = await localAdapter.putPart(
        initRes.uploadId,
        1,
        fullPayload,
      );

      const completeRes = await controller.completeMultipart('user-1', {
        sessionId: initRes.sessionId,
        parts: [{ partNumber: 1, eTag: uploadedPart.eTag }],
      });

      expect(completeRes.fileId).toBe(completeRes.blobId);
      expect(completeRes.url).toBe(
        `/api/v1/files/${completeRes.blobId}/content`,
      );
      expect(completeRes.size).toBe(fullPayload.length);

      const savedSession = harness.sessions.get(initRes.sessionId)!;
      expect(savedSession.status).toBe(UploadSessionStatus.COMPLETED);
      const stagingKey = savedSession.s3Key;

      expect(harness.enqueuedJobs[0]?.name).toBe(FILE_JOBS.PROMOTE_CAS);
      await casProcessor.process(
        fromPartial<Job>({
          id: 'job-promote-1',
          name: FILE_JOBS.PROMOTE_CAS,
          data: harness.enqueuedJobs[0].data,
        }),
      );

      const canonicalKey = `blobs/${shaHex.slice(0, 2)}/${shaHex.slice(2, 4)}/${shaHex}`;
      expect(await localAdapter.exists(canonicalKey)).toBe(true);
      expect(harness.blobs.get(completeRes.blobId)?.s3Key).toBe(canonicalKey);
      expect(harness.blobs.get(completeRes.blobId)?.checksumVerified).toBe(
        true,
      );

      expect(harness.enqueuedJobs[1]?.name).toBe(FILE_JOBS.DELETE_STAGING);
      expect(harness.enqueuedJobs[1]?.opts?.delay).toBe(
        STAGING_DELETE_DELAY_MS,
      );

      await casProcessor.process(
        fromPartial<Job>({
          id: 'job-del-1',
          name: FILE_JOBS.DELETE_STAGING,
          data: harness.enqueuedJobs[1].data,
        }),
      );
      expect(await localAdapter.exists(stagingKey)).toBe(false);
    });

    it('short-circuits initiateMultipart via Instant CAS SHA-256 deduplication and increments refCount + quota', async () => {
      const existingBytes = Buffer.from('existing-shared-dataset-bytes');
      const hashHex = ContentHash.fromBuffer(existingBytes).toHex();
      harness.blobs.set('blob-existing-mpu', {
        id: 'blob-existing-mpu',
        contentHashHex: hashHex,
        hashAlgorithm: 'SHA256',
        sizeBytes: BigInt(existingBytes.length),
        mimeType: 'application/octet-stream',
        checksumVerified: true,
        s3Key: StorageKey.forBlob(hashHex).value(),
        s3Bucket: 'flux',
        storageClass: 'STANDARD',
        status: BlobStatus.READY,
        refCount: 1,
        createdAt: new Date(),
        tombstoneAt: null,
        claimedAt: null,
      });

      const res = await controller.initiateMultipart('user-1', {
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'dataset.parquet',
        mimeType: 'application/octet-stream',
        totalSize: existingBytes.length,
        expectedHash: hashHex,
      });

      expect(res.deduplicated).toBe(true);
      expect(res.fileId).toBe('blob-existing-mpu');
      expect(harness.blobs.get('blob-existing-mpu')?.refCount).toBe(2);
      expect(harness.getUsedBytes()).toBe(BigInt(existingBytes.length));
      expect(harness.sessions.size).toBe(0);
    });

    it('scales partSize adaptively (5 MB / 16 MB / 64 MB), batch-signs part URLs, and enforces ownership/part validation', async () => {
      harness.setMaxBytes(10n * 1024n * 1024n * 1024n);

      const smallMpu = await controller.initiateMultipart('owner-1', {
        spaceId: '00000000-0000-4000-8000-000000000002',
        filename: 'small.bin',
        totalSize: 20 * 1024 * 1024,
      });
      expect(smallMpu.partSize).toBe(MIN_MULTIPART_PART_SIZE_BYTES);
      expect(smallMpu.totalParts).toBe(4);

      const mediumMpu = await controller.initiateMultipart('owner-1', {
        spaceId: '00000000-0000-4000-8000-000000000002',
        filename: 'medium.bin',
        totalSize: 150 * 1024 * 1024,
      });
      expect(mediumMpu.partSize).toBe(MULTIPART_MEDIUM_PART_SIZE_BYTES);

      const largeMpu = await controller.initiateMultipart('owner-1', {
        spaceId: '00000000-0000-4000-8000-000000000002',
        filename: 'huge.tar.gz',
        totalSize: 2 * 1024 * 1024 * 1024,
      });
      expect(largeMpu.partSize).toBe(MULTIPART_LARGE_PART_SIZE_BYTES);

      const batchRes = await controller.batchMultipartPartUrls(
        'owner-1',
        smallMpu.sessionId,
        { partNumbers: [1, 2, 3, 4] },
      );
      expect(batchRes.parts.map((p) => p.partNumber)).toEqual([1, 2, 3, 4]);
      expect(harness.sessions.get(smallMpu.sessionId)?.status).toBe(
        UploadSessionStatus.UPLOADING,
      );

      await expect(
        controller.getMultipartPartUrl('owner-1', smallMpu.sessionId, '0'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.getMultipartPartUrl('owner-1', smallMpu.sessionId, 'abc'),
      ).rejects.toThrow(BadRequestException);
      await expect(
        controller.getMultipartPartUrl('other-user', smallMpu.sessionId, '1'),
      ).rejects.toThrow(NotFoundException);
      await expect(
        controller.abortMultipart('other-user', smallMpu.sessionId),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('Concurrency, Size-Spoofing Defense & Session Recovery', () => {
    it('allows only one atomic claim across parallel completeMultipart calls and replays idempotently once COMPLETED', async () => {
      const payload = Buffer.from('%PDF-1.7\nconcurrent-complete-payload');
      const init = await uploadService.initiateMultipart({
        userId: 'user-1',
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'race-test.pdf',
        mimeType: 'application/pdf',
        totalSize: payload.length,
      });
      const part = await localAdapter.putPart(init.uploadId, 1, payload);

      const originalStat = localAdapter.stat.bind(localAdapter);
      jest.spyOn(localAdapter, 'stat').mockImplementation(async (key) => {
        await new Promise((r) => setTimeout(r, 25));
        return originalStat(key);
      });

      const outcomes = await Promise.allSettled(
        Array.from({ length: 5 }, () =>
          uploadService.completeMultipart({
            sessionId: init.sessionId,
            parts: [{ partNumber: 1, eTag: part.eTag }],
            actor: { userId: 'user-1' },
          }),
        ),
      );

      const fulfilled = outcomes.filter(
        (
          o,
        ): o is PromiseFulfilledResult<
          Awaited<ReturnType<FilesUploadService['completeMultipart']>>
        > => o.status === 'fulfilled',
      );
      const rejected = outcomes.filter(
        (o): o is PromiseRejectedResult => o.status === 'rejected',
      );

      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(4);
      for (const r of rejected) {
        expect(r.reason).toBeInstanceOf(ConflictException);
        expect(
          (
            (r.reason as ConflictException).getResponse() as {
              retryAfter?: number;
            }
          ).retryAfter,
        ).toBe(2);
      }
      expect(harness.getUsedBytes()).toBe(BigInt(payload.length));

      const replay = await uploadService.completeMultipart({
        sessionId: init.sessionId,
        parts: [{ partNumber: 1, eTag: part.eTag }],
        actor: { userId: 'user-1' },
      });
      expect(replay.blobId).toBe(fulfilled[0].value.blobId);
      expect(harness.getUsedBytes()).toBe(BigInt(payload.length));
    });

    it('charges actual stat.size instead of spoofed totalSize and cleans up staging when actual size exceeds quota', async () => {
      const actualPayload = Buffer.concat([
        Buffer.from('%PDF-1.7\n'),
        Buffer.alloc(1024, 0x61),
      ]);
      const initOk = await uploadService.initiateMultipart({
        userId: 'user-1',
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'spoof.pdf',
        mimeType: 'application/pdf',
        totalSize: 100,
      });
      const partOk = await localAdapter.putPart(
        initOk.uploadId,
        1,
        actualPayload,
      );
      const resOk = await uploadService.completeMultipart({
        sessionId: initOk.sessionId,
        parts: [{ partNumber: 1, eTag: partOk.eTag }],
        actor: { userId: 'user-1' },
      });
      expect(resOk.size).toBe(actualPayload.length);
      expect(harness.blobs.get(resOk.blobId)?.sizeBytes).toBe(
        BigInt(actualPayload.length),
      );

      // Now cap quota so initial 100B passes assertAvailable, but actual 1033B exceeds remaining quota
      harness.setMaxBytes(BigInt(actualPayload.length) + 500n);
      const initOver = await uploadService.initiateMultipart({
        userId: 'user-1',
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'over-quota-spoof.pdf',
        mimeType: 'application/pdf',
        totalSize: 100,
      });
      const partOver = await localAdapter.putPart(
        initOver.uploadId,
        1,
        actualPayload,
      );

      await expect(
        uploadService.completeMultipart({
          sessionId: initOver.sessionId,
          parts: [{ partNumber: 1, eTag: partOver.eTag }],
          actor: { userId: 'user-1' },
        }),
      ).rejects.toThrow('Storage quota exceeded');

      expect(await localAdapter.exists(initOver.storageKey)).toBe(false);
      expect(harness.sessions.get(initOver.sessionId)?.status).toBe(
        UploadSessionStatus.UPLOADING,
      );
    });

    it('aborts active sessions, cleans expired sessions, recovers stale FINALIZING leases, and sweeps unpromoted staging blobs', async () => {
      const initRes = await controller.initiateMultipart('user-1', {
        spaceId: '00000000-0000-4000-8000-000000000001',
        filename: 'large-archive.zip',
        mimeType: 'application/zip',
        totalSize: 20 * 1024 * 1024,
      });
      await localAdapter.putPart(
        initRes.uploadId,
        1,
        Buffer.from('partial-chunk-bytes'),
      );
      const stagingDir = path.join(tempDir, '.multipart', initRes.uploadId);
      expect(fs.existsSync(stagingDir)).toBe(true);

      await expect(
        controller.abortMultipart('user-1', initRes.sessionId),
      ).resolves.toEqual({ aborted: true, success: true });
      expect(fs.existsSync(stagingDir)).toBe(false);
      expect(harness.sessions.get(initRes.sessionId)?.status).toBe(
        UploadSessionStatus.ABORTED,
      );

      const staleTimestamp = new Date(
        Date.now() - (STALE_FINALIZING_LEASE_MINUTES + 2) * 60_000,
      );
      harness.sessions.set('expired-init', {
        id: 'expired-init',
        spaceId: 'user-1',
        userId: 'user-1',
        s3UploadId: 'local-mpu-expired-1',
        s3Key: 'uploads/staging/multipart/expired-init/payload.bin',
        filename: 'expired-init.bin',
        mimeType: 'application/octet-stream',
        totalSize: 1024n,
        partSize: 5_242_880,
        totalParts: 1,
        expectedHashHex: null,
        parentId: null,
        status: UploadSessionStatus.INITIALIZED,
        finalizingAt: null,
        resultBlobId: null,
        expiresAt: new Date(Date.now() - 3600_000),
        createdAt: staleTimestamp,
        updatedAt: staleTimestamp,
      });
      expect(await uploadService.cleanupExpiredSessions(50)).toBe(1);
      expect(harness.sessions.get('expired-init')?.status).toBe(
        UploadSessionStatus.ABORTED,
      );

      harness.sessions.set('stale-active', {
        id: 'stale-active',
        spaceId: 'user-1',
        userId: 'user-1',
        s3UploadId: 'local-mpu-stale-active',
        s3Key: 'uploads/staging/multipart/stale-active/payload.bin',
        filename: 'active.bin',
        mimeType: 'application/octet-stream',
        totalSize: 1024n,
        partSize: 5_242_880,
        totalParts: 1,
        expectedHashHex: null,
        parentId: null,
        status: UploadSessionStatus.FINALIZING,
        finalizingAt: staleTimestamp,
        resultBlobId: null,
        expiresAt: new Date(Date.now() + 3600_000),
        createdAt: staleTimestamp,
        updatedAt: staleTimestamp,
      });
      harness.sessions.set('stale-expired', {
        id: 'stale-expired',
        spaceId: 'user-1',
        userId: 'user-1',
        s3UploadId: 'local-mpu-stale-expired',
        s3Key: 'uploads/staging/multipart/stale-expired/payload.bin',
        filename: 'expired.bin',
        mimeType: 'application/octet-stream',
        totalSize: 1024n,
        partSize: 5_242_880,
        totalParts: 1,
        expectedHashHex: null,
        parentId: null,
        status: UploadSessionStatus.FINALIZING,
        finalizingAt: staleTimestamp,
        resultBlobId: null,
        expiresAt: new Date(Date.now() - 60_000),
        createdAt: staleTimestamp,
        updatedAt: staleTimestamp,
      });

      expect(await uploadService.recoverStaleFinalizingSessions(10)).toBe(2);
      expect(harness.sessions.get('stale-active')?.status).toBe(
        UploadSessionStatus.UPLOADING,
      );
      expect(harness.sessions.get('stale-expired')?.status).toBe(
        UploadSessionStatus.ABORTED,
      );

      harness.blobs.set('unpromoted-blob-1', {
        id: 'unpromoted-blob-1',
        contentHashHex: 'a'.repeat(64),
        hashAlgorithm: 'SHA256',
        sizeBytes: 2048n,
        mimeType: 'application/pdf',
        checksumVerified: false,
        s3Key: 'uploads/staging/u1/stuck.pdf',
        s3Bucket: 'flux',
        storageClass: 'STANDARD',
        refCount: 1,
        status: BlobStatus.READY,
        createdAt: new Date(Date.now() - 10 * 60_000),
        tombstoneAt: null,
        claimedAt: null,
      });
      expect(await uploadService.sweepUnpromotedStagingBlobs(50)).toBe(1);
      expect(harness.enqueuedJobs).toContainEqual(
        expect.objectContaining({
          name: FILE_JOBS.PROMOTE_CAS,
          data: expect.objectContaining({
            blobId: 'unpromoted-blob-1',
            stagingKey: 'uploads/staging/u1/stuck.pdf',
          }),
        }),
      );
    });
  });
});
