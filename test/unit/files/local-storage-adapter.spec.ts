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

describe('LocalStorageAdapter & LocalFilesController Seam', () => {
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

  describe('LocalStorageAdapter & LocalFilesController Seam', () => {
    it('verifies HMAC tokens, lists sorted staged parts, assembles out-of-order chunks, and enforces SHA-256 on putLocalObject', async () => {
      const resource = 'uploads/staging/user-1/paper.pdf';
      const expiresAt = Date.now() + 60_000;
      const sig = localAdapter.signToken('put', resource, expiresAt);

      expect(localAdapter.verifyToken('put', resource, expiresAt, sig)).toBe(
        true,
      );
      expect(localAdapter.verifyToken('get', resource, expiresAt, sig)).toBe(
        false,
      );
      expect(
        localAdapter.verifyToken('put', resource, Date.now() - 1000, sig),
      ).toBe(false);

      const targetKey = 'uploads/staging/multipart/sess-1/payload.bin';
      const { uploadId } =
        await localAdapter.initiateMultipartUpload(targetKey);
      expect(await localAdapter.listUploadedParts(targetKey, uploadId)).toEqual(
        [],
      );

      const res2 = await localAdapter.putPart(
        uploadId,
        2,
        Readable.from([Buffer.from('World!')]),
      );
      const res1 = await localAdapter.putPart(
        uploadId,
        1,
        Buffer.from('Hello '),
      );

      expect(await localAdapter.listUploadedParts(targetKey, uploadId)).toEqual(
        [
          { partNumber: 1, eTag: res1.eTag },
          { partNumber: 2, eTag: res2.eTag },
        ],
      );

      await localAdapter.completeMultipartUpload(targetKey, uploadId, [
        { partNumber: 2, eTag: res2.eTag },
        { partNumber: 1, eTag: res1.eTag },
      ]);
      const assembled = await fs.promises.readFile(
        localAdapter.resolveFilePath(targetKey),
        'utf8',
      );
      expect(assembled).toBe('Hello World!');

      const localController = new LocalFilesController(localAdapter);
      const payload = Buffer.from('%PDF-1.7 verified local put payload');
      const sha256Base64 = crypto
        .createHash('sha256')
        .update(payload)
        .digest('base64');

      const signedUrl = await localAdapter.getPresignedUploadUrl(
        'uploads/staging/u1/verified.pdf',
        {
          mimeType: 'application/pdf',
          checksumSha256Base64: sha256Base64,
        },
      );
      const parsed = new URL(signedUrl, 'http://localhost');
      const key = parsed.searchParams.get('key')!;
      const exp = parsed.searchParams.get('expires')!;
      const putSig = parsed.searchParams.get('sig')!;
      const shaParam = parsed.searchParams.get('sha256')!;

      await expect(
        localController.putLocalObject(
          key,
          exp,
          putSig,
          shaParam,
          fromPartial<FastifyRequest>({ body: Buffer.from('TAMPERED') }),
        ),
      ).rejects.toThrow('Content hash mismatch');
      expect(await localAdapter.exists(key)).toBe(false);

      await expect(
        localController.putLocalObject(
          key,
          exp,
          putSig,
          shaParam,
          fromPartial<FastifyRequest>({ body: payload }),
        ),
      ).resolves.toEqual({ ok: true });
      expect(await localAdapter.exists(key)).toBe(true);
    });
  });
});
