import * as crypto from 'node:crypto';
import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import { fromPartial } from '@total-typescript/shoehorn';
import { strFromU8, unzipSync } from 'fflate';
import type { GovernanceRepository } from '@/modules/experiments/governance/governance.repository';
import {
  buildPythonFluxSdkSource,
  buildTypeScriptFluxSdkSource,
} from '@/modules/experiments/ingestion/domain/sdk-bundle.domain';
import {
  buildInstallablePythonSdkPackageFiles,
  buildInstallablePythonSdkZipBuffer,
} from '@/modules/experiments/ingestion/domain/sdk-package.domain';
import { IngestionService } from '@/modules/experiments/ingestion/ingestion.service';
import type { RunService } from '@/modules/experiments/runs/run.service';

describe('Experiment Telemetry Ingestion & Python SDK Packaging', () => {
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

    it('rejects unknown SDK bundle filenames instead of silently changing language', () => {
      const ingestion = new IngestionService(
        {} as GovernanceRepository,
        {} as RunService,
      );

      expect(() =>
        ingestion.getSdkBundle('example.rb', 'https://flux.example'),
      ).toThrow(NotFoundException);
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

  it('embeds Colab, Kaggle, and Slurm HPC auto-detection into the downloadable Python SDK bundle', () => {
    const source = buildPythonFluxSdkSource('http://127.0.0.1:18300');
    expect(source).toContain('def _detect_compute_platform');
    expect(source).toContain('COLAB_RELEASE_TAG');
    expect(source).toContain('KAGGLE_KERNEL_RUN_TYPE');
    expect(source).toContain('SLURM_JOB_ID');
    expect(source).toContain('"computePlatform": _detect_compute_platform()');
  });

  it('keeps the TypeScript SDK lifecycle deep behind one client interface', () => {
    const source = buildTypeScriptFluxSdkSource('https://flux.example');
    expect(source).toContain(
      'async uploadArtifact(options: ArtifactUploadOptions)',
    );
    expect(source).toContain("POST', '/artifacts/presign'");
    expect(source).toContain("POST', '/artifacts/complete'");
    expect(source).toContain('res.status < 500 && res.status !== 429');
  });

  it('generates installable flux-exp Python SDK package files and ZIP archive', () => {
    const pkgFiles = buildInstallablePythonSdkPackageFiles(
      'https://flux.example',
    );
    expect(pkgFiles['flux-exp/pyproject.toml']).toContain(
      'flux-exp = "flux_exp.cli:main"',
    );
    const zipBuf = buildInstallablePythonSdkZipBuffer('https://flux.example');
    const unzipped = unzipSync(new Uint8Array(zipBuf));
    expect(strFromU8(unzipped['flux-exp/flux_exp/cli.py'])).toContain(
      'sync_spool_dir',
    );
  });
});
