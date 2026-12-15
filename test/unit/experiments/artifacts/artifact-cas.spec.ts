import { BadRequestException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { ArtifactRepository } from '@/modules/experiments/artifacts/artifact.repository';
import { ArtifactService } from '@/modules/experiments/artifacts/artifact.service';
import { ArtifactsController } from '@/modules/experiments/artifacts/artifacts.controller';
import type { ExperimentsAccessService } from '@/modules/experiments/core/access.service';
import {
  isBlockedArtifactExtension,
  sanitizeArtifactFilename,
} from '@/modules/experiments/core/types/experiments.type';
import {
  completeIngestedArtifact,
  presignIngestedArtifact,
} from '@/modules/experiments/ingestion/ingestion-cas.service';
import type { IngestionRepository } from '@/modules/experiments/ingestion/ingestion.repository';
import type { RunService } from '@/modules/experiments/runs/run.service';
import type { IFilesPort } from '@/modules/files/types/files.type';

describe('Experiment Artifacts Security & CAS Storage', () => {
  describe('ArtifactService + FilesModule CAS integration', () => {
    it('hydrates sha256/sizeBytes/format from FileNode, attaches CAS ref, and builds download URL', async () => {
      const findFileNodeWithBlob = jest.fn().mockResolvedValue({
        id: 'fn-1',
        spaceId: 's-1',
        filename: 'vsfc_train.parquet',
        size: BigInt(2048),
        blobId: 'blob-1',
        blob: { contentHash: new Uint8Array(Buffer.from('abc999def0', 'hex')) },
      });
      const create = jest.fn().mockResolvedValue({
        id: 'art-1',
        spaceId: 's-1',
        fileNodeId: 'fn-1',
        kind: 'dataset',
        name: 'vsfc_train',
        version: 'v1',
        format: 'parquet',
        sizeBytes: BigInt(2048),
        sha256: 'abc999def0',
      });
      const findById = jest.fn().mockResolvedValue({
        id: 'art-1',
        spaceId: 's-1',
        fileNodeId: 'fn-1',
        sha256: 'abc999def0',
        sizeBytes: BigInt(2048),
      });
      const softDelete = jest.fn().mockResolvedValue({ count: 1 });

      const attachBlobRef = jest
        .fn()
        .mockResolvedValue({ created: true, ref: null });
      const detachBlobRef = jest.fn().mockResolvedValue(true);
      const createSignedContentUrl = jest
        .fn()
        .mockReturnValue('/api/v1/files/blob-1/content?sig=1');

      const repoMock: Partial<ArtifactRepository> = {
        findFileNodeWithBlob,
        create,
        findById,
        softDelete,
      };
      const filesMock: Partial<IFilesPort> = {
        attachBlobRef,
        detachBlobRef,
        createSignedContentUrl,
      };

      const service = new ArtifactService(
        repoMock as ArtifactRepository,
        filesMock as IFilesPort,
      );

      const created = await service.create({
        spaceId: 's-1',
        userId: 'u-1',
        fileNodeId: 'fn-1',
        kind: 'dataset',
        name: 'vsfc_train',
      });

      expect(created.sizeBytes).toBe(2048);
      expect(create).toHaveBeenCalledWith(
        expect.objectContaining({
          format: 'parquet',
          sha256: 'abc999def0',
          sizeBytes: BigInt(2048),
        }),
      );
      expect(attachBlobRef).toHaveBeenCalledWith(
        expect.objectContaining({
          blobId: 'blob-1',
          ownerType: 'experiment_artifact',
          ownerId: 'art-1',
        }),
      );

      const dl = await service.getDownloadInfo('s-1', 'art-1');
      expect(dl.url).toBe('/api/v1/files/blob-1/content?sig=1');
      expect(dl.filename).toBe('vsfc_train.parquet');

      await service.softDelete('s-1', 'art-1');
      expect(detachBlobRef).toHaveBeenCalledWith(
        'experiment_artifact',
        'art-1',
      );
    });
  });

  it('sanitizes traversal segments and blocks dangerous artifact extensions', () => {
    expect(sanitizeArtifactFilename('../../evil/../../payload.exe')).toBe(
      'payload.exe',
    );
    expect(sanitizeArtifactFilename('dir\\..\\shell.sh')).toBe('shell.sh');
    expect(isBlockedArtifactExtension('train.sh')).toBe(true);
    expect(isBlockedArtifactExtension('payload.html')).toBe(true);
    expect(isBlockedArtifactExtension('model.safetensors')).toBe(false);
    expect(isBlockedArtifactExtension('checkpoint.pt')).toBe(false);
  });

  it('preserves client sha256 over unverified placeholder hashes and deduplicates via space artifact CAS fallback', async () => {
    const clientSha = 'a'.repeat(64);
    const placeholderSha = 'f'.repeat(64);
    const persistUploadedArtifact = jest
      .fn()
      .mockImplementation(async (inp: { name: string; sha256: string }) => ({
        id: 'art-1',
        spaceId: 's-1',
        kind: 'checkpoint',
        name: inp.name,
        version: 'v1',
        format: 'bin',
      }));
    const findExistingCasBlobInSpace = jest.fn().mockResolvedValue({
      id: 'blob-unpromoted',
      mimeType: 'application/octet-stream',
      sizeBytes: 128n,
    });
    const ingestionRepo = fromPartial<IngestionRepository>({
      persistUploadedArtifact,
      findExistingCasBlobInSpace,
    });
    const filesPort = fromPartial<IFilesPort>({
      findBlobByHash: jest.fn().mockResolvedValue(null),
      acquireBlob: jest.fn().mockResolvedValue(null),
      attachBlobRef: jest.fn().mockResolvedValue({ created: true, ref: null }),
      completePresignedUpload: jest.fn().mockResolvedValue({
        blobId: 'blob-unpromoted',
        cleanFilename: 'ckpt.bin',
        mimeType: 'application/octet-stream',
        sizeBytes: 128n,
        isDeduplicated: false,
        blob: {
          id: 'blob-unpromoted',
          checksumVerified: false,
          contentHashHex: placeholderSha,
        },
      }),
    });

    const completed = await completeIngestedArtifact(
      {
        spaceId: 's-1',
        userId: 'u-1',
        runService: fromPartial<RunService>({}),
        ingestionRepo,
        filesPort,
      },
      {
        mode: 'single',
        storageKey: 'uploads/staging/u-1/x.bin',
        filename: 'ckpt.bin',
        sha256: clientSha,
        kind: 'checkpoint',
      },
    );
    expect(completed.sha256).toBe(clientSha);

    const deduped = await presignIngestedArtifact(
      {
        spaceId: 's-1',
        userId: 'u-1',
        runService: fromPartial<RunService>({}),
        ingestionRepo,
        filesPort,
      },
      {
        filename: 'ckpt.bin',
        sizeBytes: 128,
        sha256: clientSha,
        kind: 'checkpoint',
      },
    );
    expect(deduped).toMatchObject({
      deduplicated: true,
      mode: 'instant_cas',
      artifact: { sha256: clientSha, isDeduplicated: true },
    });
  });

  it('validates and forwards stage filter through ArtifactsController and ArtifactService.list', async () => {
    const listBySpace = jest.fn().mockResolvedValue([
      {
        id: 'art-prod',
        spaceId: 's-1',
        kind: 'checkpoint',
        stage: 'production',
        name: 'best-ckpt',
        version: 'v2',
        sizeBytes: BigInt(512),
      },
    ]);
    const service = new ArtifactService(
      fromPartial<ArtifactRepository>({ listBySpace }),
    );
    const access = fromPartial<ExperimentsAccessService>({
      resolveSpaceAccess: jest.fn().mockResolvedValue('s-1'),
    });
    const controller = new ArtifactsController(access, service);

    const rows = await controller.list(
      'u-1',
      's-1',
      'checkpoint',
      'production',
    );
    expect(rows).toHaveLength(1);
    expect(listBySpace).toHaveBeenCalledWith('s-1', 'checkpoint', 'production');

    await expect(
      controller.list(
        'u-1',
        's-1',
        undefined,
        'invalid-stage' as Parameters<ArtifactsController['list']>[3],
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
