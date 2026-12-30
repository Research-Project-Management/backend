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
  DEFAULT_STORAGE_QUOTA_BYTES,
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

describe('Files Quota, Idempotency & Delivery Security', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('Quota, Presigned Idempotency, BlobRef & Delivery Security', () => {
    it('accounts for pending upload reservations and enforces MAX_ACTIVE_UPLOAD_SESSIONS_PER_USER in QuotaRepository', async () => {
      const spaceId = '11111111-1111-4111-8111-111111111111';
      const userId = '22222222-2222-4222-8222-222222222222';
      const countFn = jest.fn().mockResolvedValue(3);
      const mockPrisma = fromPartial<PrismaService>({
        spaceQuota: {
          findUnique: jest.fn().mockResolvedValue({
            spaceId,
            usedBytes: 2n * 1024n * 1024n * 1024n,
            maxBytes: 5n * 1024n * 1024n * 1024n,
            updatedAt: new Date(),
          }),
        },
        fileUpload: {
          aggregate: jest.fn().mockResolvedValue({
            _sum: { totalSize: 2800n * 1024n * 1024n },
          }),
          count: countFn,
        },
      });

      const quotaRepo = new QuotaRepository(mockPrisma);

      await expect(
        quotaRepo.assertAvailable(spaceId, 100n * 1024n * 1024n, {
          userId,
          enforceSessionCap: true,
        }),
      ).resolves.toBeUndefined();

      await expect(
        quotaRepo.assertAvailable(spaceId, 500n * 1024n * 1024n, {
          userId,
          enforceSessionCap: true,
        }),
      ).rejects.toThrow('Storage quota exceeded');

      countFn.mockResolvedValue(MAX_ACTIVE_UPLOAD_SESSIONS_PER_USER);
      await expect(
        quotaRepo.assertAvailable(spaceId, 1024n, {
          userId,
          enforceSessionCap: true,
        }),
      ).rejects.toThrow(
        `Too many active upload sessions (max ${MAX_ACTIVE_UPLOAD_SESSIONS_PER_USER})`,
      );
    });

    it('attributes space quota, deduplicates attachBlobRef/detachBlobRef per owner tuple, and returns personal/project quota summaries', async () => {
      const projectUuid = '11111111-1111-4111-8111-111111111111';
      const { quotaRepo, blobRepo, facade } = createStorageMocks();
      quotaRepo.findBySpaceId.mockImplementation(async (spaceId) => {
        if (spaceId === projectUuid) {
          return {
            spaceId: projectUuid,
            usedBytes: 250n * 1024n * 1024n,
            maxBytes: 1000n * 1024n * 1024n,
            updatedAt: new Date(),
          };
        }
        return null;
      });

      const controller = new FilesController(facade);
      await expect(controller.getQuota('user-1')).resolves.toMatchObject({
        usedBytes: 0,
        maxBytes: Number(DEFAULT_STORAGE_QUOTA_BYTES),
        scope: 'personal',
        spaceId: 'user-1',
      });
      await expect(
        controller.getQuota('user-1', projectUuid),
      ).resolves.toMatchObject({
        usedBytes: 250 * 1024 * 1024,
        usagePercent: 25,
        scope: 'project',
        spaceId: projectUuid,
      });

      const pdfBytes = Buffer.from('%PDF-1.7\nhello space!');
      const uploaded = await facade.uploadFile({
        userId: 'system',
        spaceId: projectUuid,
        filename: 'fulltext.json.gz',
        buffer: pdfBytes,
        mimeType: 'application/gzip',
      });
      expect(quotaRepo.incrementUsage).toHaveBeenCalledWith(
        projectUuid,
        BigInt(pdfBytes.length),
      );

      await facade.deleteFile(uploaded.fileId, { spaceId: projectUuid });
      expect(quotaRepo.decrementUsage).toHaveBeenCalledWith(
        projectUuid,
        BigInt(pdfBytes.length),
      );

      // Idempotent attachBlobRef / detachBlobRef
      const refs = new Map<string, BlobRefRecord>();
      quotaRepo.incrementUsage.mockClear();
      quotaRepo.decrementUsage.mockClear();
      blobRepo.incrementRefCount.mockResolvedValue(
        makeBlobRecord({ id: 'blob-1', contentHashHex: 'a'.repeat(64) }),
      );
      blobRepo.attachRef.mockImplementation(async (input) => {
        const k = `${input.ownerType}:${input.ownerId}`;
        const existing = refs.get(k);
        if (existing) return { created: false, ref: existing };
        const rec: BlobRefRecord = {
          blobId: input.blobId,
          spaceId: input.spaceId,
          ownerType: input.ownerType,
          ownerId: input.ownerId,
          sizeBytes: input.sizeBytes ?? 0n,
          createdAt: new Date(),
        };
        refs.set(k, rec);
        return { created: true, ref: rec };
      });
      blobRepo.detachRef.mockImplementation(async (ownerType, ownerId) => {
        const k = `${ownerType}:${ownerId}`;
        const existing = refs.get(k) ?? null;
        if (existing) refs.delete(k);
        return existing;
      });
      blobRepo.existsInSpace.mockImplementation(async () => refs.size > 0);

      const refInput = {
        blobId: 'blob-1',
        spaceId: 'space-1',
        ownerType: 'attachment',
        ownerId: 'att-99',
        sizeBytes: 500n,
      };
      expect((await facade.attachBlobRef(refInput)).created).toBe(true);
      expect((await facade.attachBlobRef(refInput)).created).toBe(false);
      expect(quotaRepo.incrementUsage).toHaveBeenCalledTimes(1);

      expect(await facade.detachBlobRef('attachment', 'att-99')).toBe(true);
      expect(await facade.detachBlobRef('attachment', 'att-99')).toBe(false);
      expect(quotaRepo.decrementUsage).toHaveBeenCalledTimes(1);
    });

    it('replays completePresignedUpload from Redis & DB fallback, rejects concurrent locks with 409, and deletes staging on over-quota', async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-presign-'));
      try {
        const localAdapter = new LocalStorageAdapter(tempDir);
        const { blobRepo, quotaRepo, sessionRepo } = createStorageMocks();
        const store = new Map<string, unknown>();
        const locks = new Set<string>();
        const redisSet = jest.fn(async (key: string, val: unknown) => {
          store.set(key, val);
        });
        const redis = fromPartial<RedisCacheService>({
          get: jest.fn(
            async (key: string) => (store.get(key) as never) ?? null,
          ),
          set: redisSet,
        });
        const lockService = fromPartial<DistributedLockService>({
          acquireLock: jest.fn(async (resource: string) => {
            if (locks.has(resource)) return null;
            locks.add(resource);
            return `token-${resource}`;
          }),
          releaseLock: jest.fn(async (resource: string) => {
            locks.delete(resource);
            return true;
          }),
        });

        const blobService = new BlobService(localAdapter, blobRepo);
        const uploadService = new FilesUploadService(
          localAdapter,
          blobService,
          blobRepo,
          quotaRepo,
          sessionRepo,
          fromPartial<Queue>({ add: jest.fn().mockResolvedValue({}) }),
          redis,
          lockService,
        );

        const payload = Buffer.from('%PDF-1.7\npresigned-idempotent');
        const stagingKey = 'uploads/staging/space-1/idem-doc.pdf';
        await localAdapter.put(stagingKey, payload);

        const first = await uploadService.completePresignedUpload({
          userId: 'user-1',
          spaceId: 'space-1',
          storageKey: stagingKey,
          filename: 'idem-doc.pdf',
          mimeType: 'application/pdf',
          sizeBytes: payload.length,
        });
        expect(redisSet).toHaveBeenCalledWith(
          expect.stringMatching(/^files:idem:complete:/),
          expect.objectContaining({ blobId: first.blobId }),
          PRESIGN_COMPLETE_IDEM_TTL_SECONDS,
        );

        const second = await uploadService.completePresignedUpload({
          userId: 'user-1',
          spaceId: 'space-1',
          storageKey: stagingKey,
          filename: 'idem-doc.pdf',
          mimeType: 'application/pdf',
        });
        expect(second.blobId).toBe(first.blobId);

        store.clear();
        const dbReplay = await uploadService.completePresignedUpload({
          userId: 'user-1',
          spaceId: 'space-1',
          storageKey: stagingKey,
          filename: 'idem-doc.pdf',
          mimeType: 'application/pdf',
        });
        expect(dbReplay.blobId).toBe(first.blobId);
        expect(quotaRepo.incrementUsage).toHaveBeenCalledTimes(1);

        const lockedKey = 'uploads/staging/space-1/locked-doc.pdf';
        const digest = crypto
          .createHash('sha256')
          .update(`space-1:${lockedKey}`)
          .digest('hex')
          .slice(0, 32);
        locks.add(`files:complete:${digest}`);
        await expect(
          uploadService.completePresignedUpload({
            userId: 'user-1',
            spaceId: 'space-1',
            storageKey: lockedKey,
            filename: 'locked-doc.pdf',
          }),
        ).rejects.toThrow(ConflictException);

        // Over-quota cleanup
        const overQuotaKey = 'uploads/staging/space-1/over-quota.pdf';
        await localAdapter.put(overQuotaKey, payload);
        quotaRepo.incrementUsage.mockRejectedValueOnce(
          new BadRequestException('Storage quota exceeded'),
        );
        await expect(
          uploadService.completePresignedUpload({
            userId: 'user-1',
            spaceId: 'space-1',
            storageKey: overQuotaKey,
            filename: 'over-quota.pdf',
            mimeType: 'application/pdf',
          }),
        ).rejects.toThrow('Storage quota exceeded');
        expect(await localAdapter.exists(overQuotaKey)).toBe(false);
      } finally {
        await fs.promises.rm(tempDir, { recursive: true, force: true });
      }
    });

    it('enforces BOLA, cross-space Hash Oracle defense, path traversal blocks, signed HMAC capabilities, and default 302 offload', async () => {
      const targetSpace = '44444444-4444-4444-8444-444444444444';
      const blobId = '33333333-3333-4333-8333-333333333333';
      const hashHex = ContentHash.fromBuffer(
        Buffer.from('private-paper'),
      ).toHex();
      const { blobs, adapter, blobRepo, uploadService, accessService, facade } =
        createStorageMocks();

      const blob = makeBlobRecord({
        id: blobId,
        contentHashHex: hashHex,
        sizeBytes: 120n,
        mimeType: 'application/pdf',
      });
      blobs.set(blobId, blob);

      // Cross-space Hash Oracle defense
      blobRepo.hasSpaceAccessToBlob.mockResolvedValueOnce(false);
      const presignProbe = await uploadService.presignUpload({
        userId: 'attacker',
        spaceId: 'other-space',
        filename: 'probe.pdf',
        mimeType: 'application/pdf',
        sizeBytes: 120,
        contentHash: hashHex,
      });
      expect(presignProbe.deduplicated).toBe(false);

      // Cross-space BOLA on controller endpoints
      const controller = new FilesController(facade);
      blobRepo.hasUserAccessToSpace.mockResolvedValue(false);
      await expect(
        controller.presign('outsider', {
          filename: 'doc.pdf',
          spaceId: targetSpace,
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.initiateMultipart('outsider', {
          filename: 'doc.bin',
          totalSize: 1024,
          spaceId: targetSpace,
        }),
      ).rejects.toThrow(ForbiddenException);
      await expect(
        controller.getQuota('outsider', targetSpace),
      ).rejects.toThrow(ForbiddenException);

      // Path traversal & restricted prefix blocks on streamObjectByKey
      const makeMockReply = () => {
        const headers = new Map<string, unknown>();
        const state = { status: 0, body: undefined as unknown };
        const reply: FastifyReply = fromPartial<FastifyReply>({
          status: jest.fn((c: number) => {
            state.status = c;
            return reply;
          }),
          header: jest.fn((k: string, v: unknown) => {
            headers.set(k.toLowerCase(), v);
            return reply;
          }),
          send: jest.fn((b?: unknown) => {
            state.body = b;
            return reply;
          }),
        });
        return { reply, state, headers };
      };

      for (const blockedUrl of [
        '/api/v1/files/objects/..%2F..%2Fetc%2Fpasswd',
        '/api/v1/files/objects/backups%2Fproject-backup.zip',
        '/api/v1/files/objects/uploads%2Fstaging%2Fsecret.bin',
        '/api/v1/files/objects/blobs%2Fe3%2Fb0%2Fsecret-hash',
      ]) {
        const { reply, state } = makeMockReply();
        await controller.streamObjectByKey(
          fromPartial<FastifyRequest>({ url: blockedUrl, headers: {} }),
          reply,
        );
        expect(state.status).toBe(403);
      }

      // Derivative HMAC enforcement vs public allowlist
      adapter.getStream.mockResolvedValue({
        stream: Readable.from([Buffer.from('webp-bytes')]),
        contentLength: 10,
      });
      const derivKey = `derivatives/aa/aa/${'a'.repeat(64)}/thumb.webp`;
      const anonDeriv = makeMockReply();
      await controller.streamObjectByKey(
        fromPartial<FastifyRequest>({
          url: `/api/v1/files/objects/${encodeURIComponent(derivKey)}`,
          headers: {},
          query: {},
        }),
        anonDeriv.reply,
      );
      expect(anonDeriv.state.status).toBe(401);

      const signedDerivPath = accessService.signObjectUrl(derivKey, 300);
      const parsedDeriv = new URL(signedDerivPath, 'http://localhost');
      const signedDeriv = makeMockReply();
      await controller.streamObjectByKey(
        fromPartial<FastifyRequest>({
          url: signedDerivPath,
          headers: {},
          query: {
            exp: parsedDeriv.searchParams.get('exp'),
            sig: parsedDeriv.searchParams.get('sig'),
          },
        }),
        signedDeriv.reply,
      );
      expect(signedDeriv.state.status).toBe(200);

      // Blob content BOLA (401/403), capability URL (200), and direct-download 302 offload vs proxy opt-out
      blobRepo.hasUserAccessToBlob.mockResolvedValue(false);
      await expect(
        controller.streamBlobContent(
          blobId,
          'paper.pdf',
          undefined,
          fromPartial<FastifyRequest>({
            url: `/api/v1/files/${blobId}/content`,
            headers: {},
          }),
          makeMockReply().reply,
        ),
      ).rejects.toThrow(UnauthorizedException);

      await expect(
        controller.getDirectDownloadUrl('outsider', blobId, 'paper.pdf'),
      ).rejects.toThrow(ForbiddenException);

      const capUrl = accessService.signBlobUrl(blobId, {
        expiresInSeconds: 120,
        filename: 'paper.pdf',
      });
      const parsedCap = new URL(capUrl, 'http://localhost');
      const capReply = makeMockReply();
      await controller.streamBlobContent(
        blobId,
        'paper.pdf',
        undefined,
        fromPartial<FastifyRequest>({ url: capUrl, headers: {} }),
        capReply.reply,
        parsedCap.searchParams.get('exp')!,
        parsedCap.searchParams.get('sig')!,
      );
      expect(capReply.state.status).toBe(200);

      // Default 302 offload when supportsDirectDownload = true, and proxy stream on redirect: false
      (adapter as { supportsDirectDownload?: boolean }).supportsDirectDownload =
        true;
      adapter.getPresignedDownloadUrl.mockResolvedValue(
        'https://r2.signed.example/paper.pdf',
      );
      blobRepo.hasUserAccessToBlob.mockResolvedValue(true);

      await expect(
        facade.resolveAuthorizedBlobContent({
          blobId,
          userId: 'owner-1',
          isDownload: false,
        }),
      ).resolves.toEqual({
        kind: 'redirect',
        location: 'https://r2.signed.example/paper.pdf',
      });

      const proxied = await facade.resolveAuthorizedBlobContent({
        blobId,
        userId: 'owner-1',
        isDownload: false,
        redirect: false,
      });
      expect(proxied.kind).toBe('stream');
    });

    it('enforces post-auth per-user burst rate limits on FilesController without pre-auth double counting', async () => {
      const reflector = new Reflector();
      const configService = new RateLimitConfigService(
        fromPartial({ get: () => undefined }),
      );
      const guard = new UserRateLimitGuard(reflector, configService);
      guard.resetMemoryBuckets();

      const getRules = (methodName: keyof FilesController) =>
        reflector.getAllAndOverride<UserRateLimitRule[]>(USER_RATE_LIMIT_KEY, [
          FilesController.prototype[methodName] as never,
          FilesController,
        ]);

      expect(getRules('presign')).toEqual([
        { bucket: 'files-presign', keyType: 'user' },
      ]);
      expect(getRules('streamBlobContent')).toEqual([
        { bucket: 'files-download', keyType: 'user-or-ip' },
      ]);

      const createPresignContext = (userId?: string): ExecutionContext =>
        fromPartial<ExecutionContext>({
          switchToHttp: () => ({
            getRequest: () => ({
              ip: '10.0.0.5',
              user: userId ? { id: userId } : undefined,
            }),
            getResponse: () => ({ header: jest.fn(), setHeader: jest.fn() }),
          }),
          getHandler: () => FilesController.prototype.presign,
          getClass: () => FilesController,
        });

      for (let i = 0; i < 5; i++) {
        await expect(guard.canActivate(createPresignContext())).resolves.toBe(
          true,
        );
      }
      for (let i = 0; i < 60; i++) {
        await expect(
          guard.canActivate(createPresignContext('rate-user-1')),
        ).resolves.toBe(true);
      }

      let thrown: unknown;
      try {
        await guard.canActivate(createPresignContext('rate-user-1'));
      } catch (err) {
        thrown = err;
      }
      expect(thrown).toBeInstanceOf(HttpException);
      expect((thrown as HttpException).getStatus()).toBe(
        HttpStatus.TOO_MANY_REQUESTS,
      );
    });
  });
});
