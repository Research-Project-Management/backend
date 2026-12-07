import * as crypto from 'node:crypto';
import {
  BadRequestException,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import type { PrismaService } from '@/core';
import type { ArtifactRepository } from '@/modules/experiments/artifacts/artifact.repository';
import { ArtifactService } from '@/modules/experiments/artifacts/artifact.service';
import type { GovernanceRepository } from '@/modules/experiments/governance/governance.repository';
import { GovernanceService } from '@/modules/experiments/governance/governance.service';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { IngestionService } from '@/modules/experiments/ingestion/ingestion.service';
import type { RunRepository } from '@/modules/experiments/runs/run.repository';
import { RunService } from '@/modules/experiments/runs/run.service';
import { ExperimentsAccessService } from '@/modules/experiments/core/access.service';
import type { ExperimentRepository } from '@/modules/experiments/core/experiment.repository';
import { ExperimentService } from '@/modules/experiments/core/experiment.service';

describe('Experiments Application Services', () => {
  describe('ExperimentsAccessService', () => {
    it('resolves "personal" alias to userId and upserts personal space', async () => {
      const upsert = jest
        .fn()
        .mockResolvedValue({ id: 'u-1', ownerUserId: 'u-1' });
      const prismaMock = fromPartial<PrismaService>({ space: { upsert } });
      const service = new ExperimentsAccessService(prismaMock);

      const resolved = await service.resolveSpaceAccess(
        'u-1',
        'personal',
        'write',
      );
      expect(resolved).toBe('u-1');
      expect(upsert).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'u-1' } }),
      );
    });

    it('blocks project viewer from write operations', async () => {
      const prismaMock = fromPartial<PrismaService>({
        space: {
          findFirst: jest.fn().mockResolvedValue({
            id: 's-proj',
            type: 'project',
            ownerUserId: null,
            projectId: 'p-1',
          }),
        },
        projectMember: {
          findFirst: jest.fn().mockResolvedValue({ role: 'viewer' }),
        },
      });
      const service = new ExperimentsAccessService(prismaMock);

      await expect(
        service.resolveSpaceAccess('u-viewer', 'p-1', 'write'),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('RunService', () => {
    it('rejects invalid completed -> running status transition and clears baseline when toggling', async () => {
      const clearBaselineInExperiment = jest
        .fn()
        .mockResolvedValue({ count: 1 });
      const update = jest.fn().mockResolvedValue({ count: 1 });
      const findById = jest.fn().mockResolvedValue({
        id: 'run-1',
        spaceId: 'u-1',
        experimentId: 'exp-1',
        status: 'completed',
        startedAt: new Date('2026-12-06T00:00:00Z'),
        durationMs: 5000,
      });

      const repoMock: Partial<RunRepository> = {
        findById,
        clearBaselineInExperiment,
        update,
      };
      const runService = new RunService(repoMock as RunRepository);

      await expect(
        runService.update('u-1', 'run-1', { status: 'running' }),
      ).rejects.toBeInstanceOf(BadRequestException);

      await runService.update('u-1', 'run-1', { isBaseline: true });
      expect(clearBaselineInExperiment).toHaveBeenCalledWith('u-1', 'exp-1');
    });
  });

  describe('IngestionService', () => {
    it('authenticates x-experiment-token via SHA-256 hash and forwards metric batches', async () => {
      const rawToken = 'flx_exp_test_secret_token_123';
      const expectedHash = crypto
        .createHash('sha256')
        .update(rawToken)
        .digest('hex');

      const findActiveTokenByHash = jest.fn().mockResolvedValue({
        id: 'tok-1',
        spaceId: 's-1',
        createdById: 'u-1',
      });
      const touchTokenLastUsed = jest.fn().mockResolvedValue({});
      const appendMetrics = jest.fn().mockResolvedValue({ count: 2 });

      const govRepoMock: Partial<GovernanceRepository> = {
        findActiveTokenByHash,
        touchTokenLastUsed,
      };
      const runServiceMock: Partial<RunService> = { appendMetrics };

      const ingestion = new IngestionService(
        govRepoMock as GovernanceRepository,
        runServiceMock as RunService,
      );

      await expect(
        ingestion.authenticateToken('bad_token'),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      await ingestion.pushMetrics(rawToken, 'run-1', [
        { key: 'loss', step: 1, value: 0.4 },
        { key: 'f1', step: 1, value: 0.85 },
      ]);

      expect(findActiveTokenByHash).toHaveBeenCalledWith(expectedHash);
      expect(touchTokenLastUsed).toHaveBeenCalledWith('tok-1');
      expect(appendMetrics).toHaveBeenCalledWith('s-1', 'run-1', [
        { key: 'loss', step: 1, value: 0.4 },
        { key: 'f1', step: 1, value: 0.85 },
      ]);
    });

    it('processes atomic batch telemetry (params, summaryMetrics, step metrics, logs) via pushBatch', async () => {
      const rawToken = 'flx_exp_batch_token_456';
      const govRepoMock = fromPartial<GovernanceRepository>({
        findActiveTokenByHash: jest.fn().mockResolvedValue({
          id: 'tok-2',
          spaceId: 's-1',
          createdById: 'u-1',
        }),
        touchTokenLastUsed: jest.fn().mockResolvedValue({}),
      });
      const getById = jest.fn().mockResolvedValue({
        id: 'run-9',
        spaceId: 's-1',
        hyperparameters: { lr: 1e-4, batch_size: 16 },
        summaryMetrics: { loss: 0.5 },
      });
      const update = jest.fn().mockResolvedValue({});
      const appendMetrics = jest.fn().mockResolvedValue({ count: 1 });
      const appendLogs = jest.fn().mockResolvedValue({ count: 1 });

      const runServiceMock = fromPartial<RunService>({
        getById,
        update,
        appendMetrics,
        appendLogs,
      });

      const ingestion = new IngestionService(govRepoMock, runServiceMock);
      const result = await ingestion.pushBatch(rawToken, 'run-9', {
        hyperparameters: { dropout: 0.1 },
        summaryMetrics: { f1: 0.91 },
        metrics: [{ key: 'f1', step: 5, value: 0.91 }],
        logs: [{ level: 'info', message: 'Epoch 5 done' }],
      });

      expect(result).toEqual({
        metricsLogged: 1,
        logsLogged: 1,
        updatedRun: true,
      });
      expect(update).toHaveBeenCalledWith('s-1', 'run-9', {
        hyperparameters: { lr: 1e-4, batch_size: 16, dropout: 0.1 },
        summaryMetrics: { loss: 0.5, f1: 0.91 },
      });
      expect(appendMetrics).toHaveBeenCalledWith('s-1', 'run-9', [
        { key: 'f1', step: 5, value: 0.91 },
      ]);
      expect(appendLogs).toHaveBeenCalledWith('s-1', 'run-9', [
        { level: 'info', message: 'Epoch 5 done' },
      ]);
    });
  });

  describe('GovernanceService Capsule Bundle', () => {
    it('exports capsule bundle with formatted manifestJson and reproducibility README.md', async () => {
      const govRepo = fromPartial<GovernanceRepository>({
        findCapsuleById: jest.fn().mockResolvedValue({
          id: 'cap-1',
          spaceId: 's-1',
          name: 'ICML Camera Ready v1',
          gitCommit: '9f8e7d6',
          baseImage: 'nvcr.io/nvidia/pytorch:24.05-py3',
          pythonVersion: '3.11',
          cudaVersion: '12.4',
          dockerDigest: null,
          manifest: {
            schemaVersion: '1.0',
            run: {
              id: 'run-1',
              name: 'sota_trial',
              hyperparameters: { lr: 0.0003 },
              summaryMetrics: { acc: 0.95 },
            },
            completeness: { score: 100, missing: [] },
            artifacts: [],
          },
        }),
      });
      const service = new GovernanceService(
        govRepo,
        fromPartial<RunRepository>({}),
      );
      const bundle = await service.getCapsuleBundle('s-1', 'cap-1');

      expect(bundle.filenameSlug).toBe('icml-camera-ready-v1');
      expect(bundle.manifestJson).toContain('"schemaVersion": "1.0"');
      expect(bundle.readmeMarkdown).toContain(
        '# Reproducibility Capsule: ICML Camera Ready v1',
      );
      expect(bundle.readmeMarkdown).toContain('git checkout 9f8e7d6');
    });
  });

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

  describe('ExperimentService (Library Paper Backlink Filter)', () => {
    it('forwards paperRefId filter to ExperimentRepository.listBySpace', async () => {
      const listBySpace = jest.fn().mockResolvedValue([
        {
          id: 'exp-1',
          code: 'EXP-VIT',
          name: 'ViT Scaling',
          paperRefId: 'paper-42',
        },
      ]);
      const repoMock = fromPartial<ExperimentRepository>({ listBySpace });
      const service = new ExperimentService(repoMock);

      const res = await service.list('space-1', false, 'paper-42');
      expect(res).toHaveLength(1);
      expect(listBySpace).toHaveBeenCalledWith('space-1', false, 'paper-42');
    });
  });
});
