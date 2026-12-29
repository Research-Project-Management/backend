jest.mock('jsdom', () => ({
  JSDOM: jest.fn().mockImplementation(() => ({
    window: { document: {} },
  })),
}));
jest.mock('@mozilla/readability', () => ({
  Readability: jest.fn().mockImplementation(() => ({
    parse: () => null,
  })),
}));
jest.mock('dompurify', () => () => ({
  sanitize: (val: string) => val,
}));

import { createHash, randomUUID } from 'node:crypto';
import { strFromU8, unzipSync } from 'fflate';
import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import {
  FastifyAdapter,
  NestFastifyApplication,
} from '@nestjs/platform-fastify';
import { Test, TestingModule } from '@nestjs/testing';
import { AppModule } from '@/app.module';
import {
  GlobalExceptionFilter,
  PrismaService,
  TransformInterceptor,
} from '@/core';
import { setupFastifyPlugins } from '@/core/http/setup/plugins.setup';

jest.setTimeout(90000);

function buildMultipartFormPayload(
  fields: Record<string, string>,
  file: { filename: string; mimeType: string; content: Buffer },
): { body: Buffer; contentType: string } {
  const boundary = `----FluxExpE2EBoundary${randomUUID().replace(/-/g, '')}`;
  const chunks: Buffer[] = [];

  for (const [key, value] of Object.entries(fields)) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${value}\r\n`,
        'utf8',
      ),
    );
  }

  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.filename}"\r\nContent-Type: ${file.mimeType}\r\n\r\n`,
      'utf8',
    ),
  );
  chunks.push(file.content);
  chunks.push(Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8'));

  return {
    body: Buffer.concat(chunks),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe('Experiments Closed-Loop Lifecycle (E2E + PostgreSQL)', () => {
  let app: NestFastifyApplication;
  let prisma: PrismaService;
  let ownerUserId = '';
  let viewerUserId = '';
  let projectId = '';
  let projectSpaceId = '';
  let workItemId = '';
  let pageId = '';
  let ownerAuthHeader = '';
  let viewerAuthHeader = '';

  let protocolId = '';
  let experimentId = '';
  let sdkToken = '';
  let sdkRunId = '';
  let baselineRunId = '';
  let uploadedArtifactId = '';
  let capsuleId = '';

  beforeAll(async () => {
    process.env.DISABLE_REDIS = 'true';
    process.env.NODE_ENV = 'test';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication<NestFastifyApplication>(
      new FastifyAdapter({ bodyLimit: 25 * 1024 * 1024 }),
    );

    await setupFastifyPlugins(app);

    const reflector = app.get(Reflector);
    app.useGlobalInterceptors(new TransformInterceptor(reflector));
    app.useGlobalFilters(new GlobalExceptionFilter());
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: false,
      }),
    );

    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    prisma = app.get(PrismaService);
    const jwtService = app.get(JwtService);
    const configService = app.get(ConfigService);
    const jwtSecret =
      configService.get<string>('JWT_SECRET') ||
      process.env.JWT_SECRET ||
      'test-secret';

    const tag = randomUUID().slice(0, 8);
    const owner = await prisma.user.create({
      data: {
        email: `exp-owner-${tag}@flux-e2e.local`,
        status: 'active',
      },
    });
    const viewer = await prisma.user.create({
      data: {
        email: `exp-viewer-${tag}@flux-e2e.local`,
        status: 'active',
      },
    });
    ownerUserId = owner.id;
    viewerUserId = viewer.id;

    const project = await prisma.project.create({
      data: {
        name: `Experiments E2E ${tag}`,
        identifier: `EX${tag.slice(0, 4).toUpperCase()}`,
        createdById: ownerUserId,
        modules: ['overview', 'work_items', 'pages', 'experiments'],
      },
    });
    projectId = project.id;

    const projectSpace = await prisma.space.upsert({
      where: { id: project.id },
      create: {
        id: project.id,
        type: 'project',
        projectId: project.id,
      },
      update: {},
    });
    projectSpaceId = projectSpace.id;

    await prisma.projectMember.createMany({
      data: [
        { projectId, userId: ownerUserId, role: 'owner' },
        { projectId, userId: viewerUserId, role: 'reviewer' },
      ],
      skipDuplicates: true,
    });

    const todoState = await prisma.workItemState.create({
      data: {
        spaceId: projectSpaceId,
        name: 'Todo',
        group: 'unstarted',
        sequence: 1,
        isDefault: true,
      },
    });

    const workItem = await prisma.workItem.create({
      data: {
        spaceId: projectSpaceId,
        stateId: todoState.id,
        title: 'Validate LoRA rank ablation on benchmark',
        identifier: `${project.identifier}-1`,
        sequenceNumber: 1,
        createdById: ownerUserId,
      },
    });
    workItemId = workItem.id;

    const page = await prisma.page.create({
      data: {
        spaceId: projectSpaceId,
        title: 'ICML 2027 Paper',
        createdById: ownerUserId,
      },
    });
    pageId = page.id;

    const ownerToken = await jwtService.signAsync(
      { sub: ownerUserId, id: ownerUserId, email: owner.email, typ: 'access' },
      { secret: jwtSecret, expiresIn: '1h' },
    );
    const viewerToken = await jwtService.signAsync(
      {
        sub: viewerUserId,
        id: viewerUserId,
        email: viewer.email,
        typ: 'access',
      },
      { secret: jwtSecret, expiresIn: '1h' },
    );
    ownerAuthHeader = `Bearer ${ownerToken}`;
    viewerAuthHeader = `Bearer ${viewerToken}`;
  });

  afterAll(async () => {
    if (prisma && ownerUserId) {
      const spaceIds = [ownerUserId, viewerUserId, projectSpaceId].filter(
        Boolean,
      );
      if (spaceIds.length > 0) {
        await prisma.fileBlobRef.deleteMany({
          where: { spaceId: { in: spaceIds } },
        });
      }
      await prisma.fileVersion.deleteMany({
        where: { createdById: ownerUserId },
      });
      await prisma.fileNode.deleteMany({
        where: { createdById: ownerUserId },
      });
      if (projectId) {
        await prisma.project.deleteMany({ where: { id: projectId } });
      }
      if (spaceIds.length > 0) {
        await prisma.space.deleteMany({
          where: { id: { in: spaceIds } },
        });
      }
      await prisma.user.deleteMany({
        where: { id: { in: [ownerUserId, viewerUserId].filter(Boolean) } },
      });
    }
    if (app) {
      await app.close();
    }
  });

  it('enforces Personal Space isolation and Project Space viewer read-only RBAC', async () => {
    const personalGroupRes = await app.inject({
      method: 'POST',
      url: '/api/v1/spaces/personal/experiments',
      headers: { authorization: ownerAuthHeader },
      payload: {
        code: 'PERS-01',
        name: 'Personal Sandbox Experiment',
        domain: 'ai-ml',
      },
    });
    expect(personalGroupRes.statusCode).toBe(201);

    const crossPersonalRead = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${ownerUserId}/experiments`,
      headers: { authorization: viewerAuthHeader },
    });
    expect(crossPersonalRead.statusCode).toBe(403);

    const protoRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/protocols`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        code: 'PROTO-01',
        title: 'Deterministic Benchmark SOP',
        steps: [
          {
            stepNumber: 1,
            title: 'Deterministic Seed',
            commandOrAction: 'Fix CUDA deterministic seeds',
            isVerified: true,
          },
        ],
      },
    });
    expect(protoRes.statusCode).toBe(201);
    protocolId = JSON.parse(protoRes.body).data.id;

    const groupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        code: 'EXP-LORA',
        name: 'PhoBERT LoRA Ablations',
        domain: 'ai-ml',
        hypothesis: 'Rank-16 LoRA improves F1 with lower validation loss',
        protocolId,
      },
    });
    expect(groupRes.statusCode).toBe(201);
    experimentId = JSON.parse(groupRes.body).data.id;

    const viewerRead = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments`,
      headers: { authorization: viewerAuthHeader },
    });
    expect(viewerRead.statusCode).toBe(200);
    expect(JSON.parse(viewerRead.body).data).toHaveLength(1);

    const viewerWrite = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments`,
      headers: { authorization: viewerAuthHeader },
      payload: { code: 'FORBID', name: 'Should Fail' },
    });
    expect(viewerWrite.statusCode).toBe(403);
  });

  it('ingests live SDK runs, batch telemetry, and multipart binary CAS artifacts with SHA-256 lineage', async () => {
    const tokenRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/tokens`,
      headers: { authorization: ownerAuthHeader },
      payload: { name: 'A100 Cluster Worker' },
    });
    expect(tokenRes.statusCode).toBe(201);
    sdkToken = JSON.parse(tokenRes.body).data.token;
    expect(sdkToken.startsWith('flx_exp_')).toBe(true);

    const unauthorizedIngest = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/runs',
      headers: { 'x-experiment-token': 'flx_exp_invalid_token' },
      payload: { experimentId, name: 'bad-run' },
    });
    expect(unauthorizedIngest.statusCode).toBe(401);

    const startRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/runs',
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        experimentId,
        protocolId,
        name: 'lora-r16-seed42',
        device: 'NVIDIA A100-80GB',
        gitBranch: 'feat/lora-r16',
        gitCommit: '9f8e7d6c5b4a',
        hyperparameters: { lr: 0.0002, rank: 16, dropout: 0.1 },
      },
    });
    expect(startRes.statusCode).toBe(201);
    sdkRunId = JSON.parse(startRes.body).data.id;

    const batchPoints = Array.from({ length: 120 }, (_, i) => {
      const step = i + 1;
      return {
        key: 'loss',
        step,
        value: step === 57 ? 4.75 : Number((1.2 / Math.sqrt(step)).toFixed(4)),
      };
    });

    const batchRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${sdkRunId}/batch`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        metrics: batchPoints,
        logs: [
          { level: 'info', message: 'Epoch 1 started on NVIDIA A100-80GB' },
          { level: 'warn', message: 'Gradient spike observed at step 57' },
        ],
      },
    });
    expect(batchRes.statusCode).toBe(201);
    expect(JSON.parse(batchRes.body).data).toMatchObject({
      metricsLogged: 120,
      logsLogged: 2,
    });

    const parquetBytes = Buffer.from(
      'PAR1-simulated-apache-parquet-checkpoint-payload-PAR1',
      'utf8',
    );
    const expectedSha256 = createHash('sha256')
      .update(parquetBytes)
      .digest('hex');

    const multipart = buildMultipartFormPayload(
      {
        name: 'eval-predictions',
        version: 'v1',
        kind: 'dataset',
        stage: 'best',
        runId: sdkRunId,
        role: 'output',
      },
      {
        filename: 'eval-predictions.parquet',
        mimeType: 'application/octet-stream',
        content: parquetBytes,
      },
    );

    const uploadRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/artifacts/upload',
      headers: {
        'x-experiment-token': sdkToken,
        'content-type': multipart.contentType,
      },
      payload: multipart.body,
    });
    expect(uploadRes.statusCode).toBe(201);
    const uploadedArtifact = JSON.parse(uploadRes.body).data;
    uploadedArtifactId = uploadedArtifact.id;
    expect(uploadedArtifact.sha256).toBe(expectedSha256);
    expect(uploadedArtifact.fileNodeId).toBeTruthy();
    expect(uploadedArtifact.linkedRunId).toBe(sdkRunId);
    expect(uploadedArtifact.sizeBytes).toBe(parquetBytes.byteLength);

    const finishRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/experiments/ingest/runs/${sdkRunId}/finish`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        status: 'completed',
        durationMs: 18400,
        summaryMetrics: { f1: 0.92, loss: 0.24 },
      },
    });
    expect(finishRes.statusCode).toBe(200);
    expect(JSON.parse(finishRes.body).data.status).toBe('completed');
  });

  it('compares runs, downsamples curves via LTTB, links Work Items, and syncs LaTeX tables to Pages', async () => {
    const baseRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'baseline-r8-seed42',
        status: 'completed',
        hyperparameters: { lr: 0.0002, rank: 8, dropout: 0.1 },
        summaryMetrics: { f1: 0.85, loss: 0.39 },
      },
    });
    expect(baseRes.statusCode).toBe(201);
    baselineRunId = JSON.parse(baseRes.body).data.id;

    const markBaselineRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { isBaseline: true },
    });
    expect(markBaselineRes.statusCode).toBe(200);

    const compareRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/compare`,
      headers: { authorization: ownerAuthHeader },
      payload: { runIds: [baselineRunId, sdkRunId] },
    });
    expect(compareRes.statusCode).toBe(201);
    const cmp = JSON.parse(compareRes.body).data;
    expect(cmp.baselineRunId).toBe(baselineRunId);
    expect(cmp.bestRunIds).toEqual({ f1: sdkRunId, loss: sdkRunId });
    expect(cmp.paretoOptimalRunIds).toContain(sdkRunId);
    const loraRow = cmp.rows.find(
      (r: { runId: string }) => r.runId === sdkRunId,
    );
    expect(loraRow.ablationFactor).toBe('rank');

    const matrixRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/metrics-matrix`,
      headers: { authorization: ownerAuthHeader },
      payload: { runIds: [sdkRunId], maxPoints: 20 },
    });
    expect(matrixRes.statusCode).toBe(201);
    const matrix = JSON.parse(matrixRes.body).data;
    expect(matrix.steps.length).toBeLessThanOrEqual(20);
    expect(matrix.steps[0].step).toBe(1);
    expect(matrix.steps[matrix.steps.length - 1].step).toBe(120);
    expect(matrix.steps.some((s: { step: number }) => s.step === 57)).toBe(
      true,
    );

    const syncCreateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-to-page`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        pageId,
        targetFilePath: 'tables/main-results.tex',
        runIds: [baselineRunId, sdkRunId],
        metricKeys: ['f1', 'loss'],
        style: 'booktabs',
        caption: 'Ablation Results',
        label: 'tab:ablation',
      },
    });
    expect(syncCreateRes.statusCode).toBe(201);
    const syncedCreate = JSON.parse(syncCreateRes.body).data;
    expect(syncedCreate.action).toBe('created');
    expect(syncedCreate.filePath).toBe('tables/main-results.tex');
    expect(syncedCreate.latex).toContain('\\textbf{0.9200}');

    const syncUpdateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-to-page`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        pageId,
        targetFilePath: 'tables/main-results.tex',
        runIds: [baselineRunId, sdkRunId],
        metricKeys: ['f1', 'loss'],
        style: 'ieee',
      },
    });
    expect(syncUpdateRes.statusCode).toBe(201);
    expect(JSON.parse(syncUpdateRes.body).data.action).toBe('updated');

    const linkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/work-item-links`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        workItemId,
        entityId: sdkRunId,
        title: 'lora-r16-seed42',
      },
    });
    expect(linkRes.statusCode).toBe(201);

    const listLinksRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/work-item-links?entityId=${sdkRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(listLinksRes.statusCode).toBe(200);
    expect(JSON.parse(listLinksRes.body).data).toHaveLength(1);

    const unlinkRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/work-item-links?workItemId=${workItemId}&entityId=${sdkRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(unlinkRes.statusCode).toBe(200);
  });

  it('packages 100%-complete reproducibility capsules and enforces trash-first permanent delete', async () => {
    const capsuleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runId: sdkRunId,
        name: 'ICML Camera-Ready Capsule',
        pythonVersion: '3.12',
        cudaVersion: '12.4',
        baseImage: 'pytorch/pytorch:2.5.0-cuda12.4',
      },
    });
    expect(capsuleRes.statusCode).toBe(201);
    const capsule = JSON.parse(capsuleRes.body).data;
    capsuleId = capsule.id;
    expect(capsule.manifest.completeness.score).toBe(100);

    const bundleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules/${capsuleId}/bundle`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(bundleRes.statusCode).toBe(200);
    const bundle = JSON.parse(bundleRes.body).data;
    expect(bundle.manifestJson).toContain('eval-predictions');
    expect(bundle.readmeMarkdown).toContain('git checkout 9f8e7d6c5b4a');

    const prematurePermDelete = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}/permanent`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(prematurePermDelete.statusCode).toBe(404);

    const softDel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(softDel.statusCode).toBe(200);

    const restoreRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}/restore`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(restoreRes.statusCode).toBe(201);

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}`,
      headers: { authorization: ownerAuthHeader },
    });

    const permDel = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}/permanent`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(permDel.statusCode).toBe(200);

    const goneRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${baselineRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(goneRes.statusCode).toBe(404);
  });

  it('verifies JWT manual telemetry append, interactive metricDirections/Pareto compare, sweeps, artifact stage promotion, and group trash/restore', async () => {
    // 1. Single-run GET + JWT manual step metric & console log append + single-run LTTB downsampling
    const getRunRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(getRunRes.statusCode).toBe(200);
    expect(JSON.parse(getRunRes.body).data.id).toBe(sdkRunId);

    const manualMetricRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/metrics`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        points: [{ key: 'eval_f1', step: 1, value: 0.925 }],
      },
    });
    expect(manualMetricRes.statusCode).toBe(201);

    const manualLogRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/logs`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        entries: [
          { level: 'info', message: 'Manual human audit check passed' },
        ],
      },
    });
    expect(manualLogRes.statusCode).toBe(201);

    const logsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/logs?limit=50`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(logsRes.statusCode).toBe(200);
    const logMessages = (
      JSON.parse(logsRes.body).data as Array<{ message: string }>
    ).map((l) => l.message);
    expect(logMessages).toContain('Manual human audit check passed');

    const downsampledMetricsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/metrics?key=loss&maxPoints=15`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(downsampledMetricsRes.statusCode).toBe(200);
    const downsampledPoints = JSON.parse(downsampledMetricsRes.body)
      .data as Array<{ step: number; value: number }>;
    expect(downsampledPoints.length).toBeLessThanOrEqual(15);
    expect(
      downsampledPoints.some((pt) => pt.step === 57 && pt.value === 4.75),
    ).toBe(true);

    // 2. Interactive metricDirections & objectiveKeys override on POST /compare
    const secondRunRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'lora-r8-fast',
        status: 'completed',
        isBaseline: true,
        hyperparameters: { lr: 0.0001, rank: 8 },
        summaryMetrics: { f1: 0.85, loss: 0.34 },
      },
    });
    expect(secondRunRes.statusCode).toBe(201);
    const secondRunId = JSON.parse(secondRunRes.body).data.id as string;

    const flippedCompareRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/compare`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runIds: [secondRunId, sdkRunId],
        metricDirections: { f1: 'minimize' },
        objectiveKeys: ['f1', 'loss'],
      },
    });
    expect(flippedCompareRes.statusCode).toBe(201);
    const flippedCompare = JSON.parse(flippedCompareRes.body).data;
    expect(flippedCompare.metricDirections.f1).toBe('minimize');
    expect(flippedCompare.bestRunIds.f1).toBe(secondRunId);

    // 3. Hyperparameter Sweep creation, run assignment, analysis, and deletion
    const createSweepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'LoRA Rank & LR Bayesian Sweep',
        method: 'bayesian',
        objectiveKey: 'f1',
        objectiveDirection: 'maximize',
      },
    });
    expect(createSweepRes.statusCode).toBe(201);
    const sweepId = JSON.parse(createSweepRes.body).data.id as string;

    const assignSweep1 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { sweepId },
    });
    expect(assignSweep1.statusCode).toBe(200);

    const assignSweep2 = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${secondRunId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { sweepId },
    });
    expect(assignSweep2.statusCode).toBe(200);

    const listBySweepRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs?sweepId=${sweepId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(listBySweepRes.statusCode).toBe(200);
    expect(JSON.parse(listBySweepRes.body).data.items).toHaveLength(2);

    const listSweepsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps?experimentId=${experimentId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(listSweepsRes.statusCode).toBe(200);
    expect(JSON.parse(listSweepsRes.body).data).toHaveLength(1);

    const analyzeSweepRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${sweepId}/analysis`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(analyzeSweepRes.statusCode).toBe(200);
    const sweepAnalysis = JSON.parse(analyzeSweepRes.body).data;
    expect(sweepAnalysis.bestRun.id).toBe(sdkRunId);
    expect(sweepAnalysis.sweep.runs).toHaveLength(2);

    const deleteSweepRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${sweepId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(deleteSweepRes.statusCode).toBe(200);

    // 4. Artifact getById, download metadata, stage promotion, and capsule filter by runId
    const getArtifactRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-artifacts/${uploadedArtifactId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(getArtifactRes.statusCode).toBe(200);
    expect(JSON.parse(getArtifactRes.body).data.id).toBe(uploadedArtifactId);

    const promoteArtifactRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-artifacts/${uploadedArtifactId}/stage`,
      headers: { authorization: ownerAuthHeader },
      payload: { stage: 'production' },
    });
    expect(promoteArtifactRes.statusCode).toBe(200);
    expect(JSON.parse(promoteArtifactRes.body).data.stage).toBe('production');

    const capsulesByRunRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules?runId=${sdkRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(capsulesByRunRes.statusCode).toBe(200);
    expect(JSON.parse(capsulesByRunRes.body).data).toHaveLength(1);

    // 5. Experiment Group getById, soft delete to Trash, list includeDeleted, and restore
    const getGroupRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${experimentId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(getGroupRes.statusCode).toBe(200);
    expect(JSON.parse(getGroupRes.body).data.id).toBe(experimentId);

    const trashGroupRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${experimentId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(trashGroupRes.statusCode).toBe(200);

    const activeGroupsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(activeGroupsRes.statusCode).toBe(200);
    expect(JSON.parse(activeGroupsRes.body).data).toHaveLength(0);

    const deletedGroupsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments?includeDeleted=true`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(deletedGroupsRes.statusCode).toBe(200);
    const deletedGroups = JSON.parse(deletedGroupsRes.body).data as Array<{
      id: string;
      deletedAt: string | null;
    }>;
    expect(
      deletedGroups.some((g) => g.id === experimentId && g.deletedAt !== null),
    ).toBe(true);

    const restoreGroupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${experimentId}/restore`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(restoreGroupRes.statusCode).toBe(201);
    expect(JSON.parse(restoreGroupRes.body).data.deletedAt).toBeNull();
  });

  it('verifies full Level 1–4 capabilities: SDK download, 0-byte CAS dedup, SQL M4+LTTB, Ask-and-Tell TPE+ASHA, Welch/Bootstrap multi-seed LaTeX, Capsule ZIP, Page Drift & permanent group delete', async () => {
    // 1. Standalone zero-dependency SDK download endpoints
    const pySdkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments/ingest/sdk/flux-exp-sdk-python.py',
    });
    expect(pySdkRes.statusCode).toBe(200);
    expect(pySdkRes.body).toContain('class JsonlOfflineSpool');
    expect(pySdkRes.body).toContain('def ask_sweep');

    const tsSdkRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments/ingest/sdk/flux-exp-sdk-typescript.ts',
    });
    expect(tsSdkRes.statusCode).toBe(200);
    expect(tsSdkRes.body).toContain('export class FluxExperimentClient');

    // 2. Clone run, tags filter, heartbeat lease, and 0-byte pre-flight SHA-256 CAS deduplication
    const cloneRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/clone`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(cloneRes.statusCode).toBe(201);
    const clonedRunId = JSON.parse(cloneRes.body).data.id as string;

    await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${clonedRunId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { tags: ['Camera-Ready', 'ablation'], status: 'completed' },
    });

    const tagFilterRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs?tag=camera-ready&sortBy=name&sortDir=asc`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(tagFilterRes.statusCode).toBe(200);
    expect(
      (JSON.parse(tagFilterRes.body).data.items as Array<{ id: string }>).some(
        (r) => r.id === clonedRunId,
      ),
    ).toBe(true);

    const hbRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${sdkRunId}/heartbeat`,
      headers: { 'x-experiment-token': sdkToken },
    });
    // A completed run no longer owns a live lease. Heartbeat is accepted only
    // while the run is running, so the terminal lifecycle state must conflict.
    expect(hbRes.statusCode).toBe(409);

    const existingSha256 = createHash('sha256')
      .update(
        Buffer.from(
          'PAR1-simulated-apache-parquet-checkpoint-payload-PAR1',
          'utf8',
        ),
      )
      .digest('hex');

    const instantCasRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/artifacts/presign',
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        filename: 'dedup-predictions.parquet',
        sizeBytes: 53,
        sha256: existingSha256,
        kind: 'dataset',
        name: 'dedup-predictions',
        version: 'v2',
        runId: clonedRunId,
        role: 'input',
      },
    });
    expect(instantCasRes.statusCode).toBe(201);
    const instantCasData = JSON.parse(instantCasRes.body).data;
    expect(instantCasData.deduplicated).toBe(true);
    expect(instantCasData.mode).toBe('instant_cas');

    // 3. Two-stage PostgreSQL M4 + LTTB downsampling over 2,500 high-frequency steps
    const highFreqPoints = Array.from({ length: 2500 }, (_, idx) => {
      const step = idx + 1;
      return {
        key: 'grad_norm',
        step,
        value:
          step === 1337 ? 88.88 : Number((2.5 / Math.sqrt(step)).toFixed(4)),
      };
    });
    const highFreqBatch = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${clonedRunId}/metrics`,
      headers: { 'x-experiment-token': sdkToken },
      payload: { points: highFreqPoints },
    });
    expect(highFreqBatch.statusCode).toBe(201);

    const m4SampledRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${clonedRunId}/metrics?key=grad_norm&maxPoints=30`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(m4SampledRes.statusCode).toBe(200);
    const m4Sampled = JSON.parse(m4SampledRes.body).data as Array<{
      step: number;
      value: number;
    }>;
    expect(m4Sampled.length).toBeLessThanOrEqual(30);
    expect(m4Sampled.some((p) => p.step === 1337 && p.value === 88.88)).toBe(
      true,
    );

    // 4. Active Ask-and-Tell Bayesian HPO (TPE + ASHA early-stopping pruner)
    const hpoSweepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'Active Bayesian TPE + ASHA Study',
        method: 'bayesian',
        objectiveKey: 'f1',
        objectiveDirection: 'maximize',
        maxTrials: 10,
        searchSpace: {
          lr: { type: 'float', min: 0.00001, max: 0.01, log: true },
          rank: { type: 'int', min: 4, max: 32, step: 4 },
        },
        prunerConfig: {
          enabled: true,
          minResource: 5,
          reductionFactor: 2,
        },
      },
    });
    expect(hpoSweepRes.statusCode).toBe(201);
    const activeSweepId = JSON.parse(hpoSweepRes.body).data.id as string;

    const trialIds: string[] = [];
    const peerScores = [0.89, 0.87];
    for (let i = 0; i < 2; i += 1) {
      const askRes = await app.inject({
        method: 'POST',
        url: `/api/v1/experiments/ingest/sweeps/${activeSweepId}/ask`,
        headers: { 'x-experiment-token': sdkToken },
        payload: { device: 'A100' },
      });
      expect(askRes.statusCode).toBe(201);
      const asked = JSON.parse(askRes.body).data;
      expect(typeof asked.hyperparameters.lr).toBe('number');
      trialIds.push(asked.runId);

      await app.inject({
        method: 'POST',
        url: `/api/v1/experiments/ingest/runs/${asked.runId}/batch`,
        headers: { 'x-experiment-token': sdkToken },
        payload: {
          metrics: [{ key: 'f1', step: 5, value: peerScores[i] }],
        },
      });
      await app.inject({
        method: 'PATCH',
        url: `/api/v1/experiments/ingest/runs/${asked.runId}/finish`,
        headers: { 'x-experiment-token': sdkToken },
        payload: { status: 'completed', summaryMetrics: { f1: peerScores[i] } },
      });
    }

    // 3rd trial reports poor intermediate f1=0.41 at rung step=5 -> ASHA triggers shouldPrune=true!
    const thirdAsk = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/sweeps/${activeSweepId}/ask`,
      headers: { 'x-experiment-token': sdkToken },
      payload: { device: 'A100' },
    });
    expect(thirdAsk.statusCode).toBe(201);
    const thirdTrialId = JSON.parse(thirdAsk.body).data.runId as string;

    const prunedBatch = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${thirdTrialId}/batch`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        metrics: [{ key: 'f1', step: 5, value: 0.41 }],
      },
    });
    expect(prunedBatch.statusCode).toBe(201);
    expect(JSON.parse(prunedBatch.body).data.shouldPrune).toBe(true);

    // 5. Multi-seed Welch's t-test + Bootstrap CI + LaTeX \mu \pm \sigma + Page Sync Drift
    const seedRunIds: string[] = [];
    for (const s of [1, 2, 3]) {
      const bRes = await app.inject({
        method: 'POST',
        url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
        headers: { authorization: ownerAuthHeader },
        payload: {
          experimentId,
          name: `base-model-seed-${s}`,
          status: 'completed',
          isBaseline: s === 1,
          hyperparameters: { model: 'base', seed: s },
          summaryMetrics: { f1: 0.81 + s * 0.002 },
        },
      });
      seedRunIds.push(JSON.parse(bRes.body).data.id);

      const pRes = await app.inject({
        method: 'POST',
        url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
        headers: { authorization: ownerAuthHeader },
        payload: {
          experimentId,
          name: `lora-model-seed-${s}`,
          status: 'completed',
          hyperparameters: { model: 'lora', seed: s },
          summaryMetrics: { f1: 0.91 + s * 0.002 },
        },
      });
      seedRunIds.push(JSON.parse(pRes.body).data.id);
    }

    const statCompareRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/compare`,
      headers: { authorization: ownerAuthHeader },
      payload: { runIds: seedRunIds },
    });
    expect(statCompareRes.statusCode).toBe(201);
    const statCompare = JSON.parse(statCompareRes.body).data;
    const loraGroup = statCompare.seedGroups.find(
      (g: { hyperparameters: { model?: string } }) =>
        g.hyperparameters.model === 'lora',
    );
    expect(loraGroup.significance.f1.isSignificant).toBe(true);
    expect(loraGroup.significance.f1.significanceTier).toBe('p<0.01');

    const syncGroupedRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-to-page`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        pageId,
        targetPath: 'tables/multiseed.tex',
        label: 'tab:multiseed',
        runIds: seedRunIds,
        metricKeys: ['f1'],
        style: 'booktabs',
        groupBySeed: true,
        includeSignificance: true,
      },
    });
    expect(syncGroupedRes.statusCode).toBe(201);
    const syncedGrouped = JSON.parse(syncGroupedRes.body).data;
    expect(syncedGrouped.latex).toContain('\\pm');
    expect(syncedGrouped.latex).toContain('^{\\dagger}');

    const cleanDriftRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/page-syncs?pageId=${pageId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(cleanDriftRes.statusCode).toBe(200);
    const cleanSync = (
      JSON.parse(cleanDriftRes.body).data as Array<{
        targetPath: string;
        driftStatus: string;
      }>
    ).find((s) => s.targetPath === 'tables/multiseed.tex');
    expect(cleanSync?.driftStatus).toBe('up_to_date');

    // Log a brand-new SOTA run (f1 = 0.985) -> page syncs automatically detect new_sota_available!
    await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'breakthrough-sota',
        status: 'completed',
        isSota: true,
        hyperparameters: { model: 'lora-v2' },
        summaryMetrics: { f1: 0.985 },
      },
    });

    const sotaDriftRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/page-syncs?pageId=${pageId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(sotaDriftRes.statusCode).toBe(200);
    const driftedSync = (
      JSON.parse(sotaDriftRes.body).data as Array<{
        targetPath: string;
        driftStatus: string;
      }>
    ).find((s) => s.targetPath === 'tables/multiseed.tex');
    expect(driftedSync?.driftStatus).toBe('new_sota_available');

    // 6. Download binary .zip Reproducibility Capsule archive & verify contents
    const zipRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules/${capsuleId}/archive`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(zipRes.statusCode).toBe(200);
    expect(zipRes.headers['content-type']).toContain('application/zip');
    const unzipped = unzipSync(new Uint8Array(zipRes.rawPayload));
    const entryNames = Object.keys(unzipped);
    expect(entryNames.some((n) => n.endsWith('/capsule.json'))).toBe(true);
    expect(entryNames.some((n) => n.endsWith('/reproduce.sh'))).toBe(true);
    expect(entryNames.some((n) => n.endsWith('/CITATION.cff'))).toBe(true);
    const reproShKey = entryNames.find((n) => n.endsWith('/reproduce.sh'))!;
    expect(strFromU8(unzipped[reproShKey])).toContain(
      'git checkout 9f8e7d6c5b4a',
    );

    // 7. Trash-first permanent delete of an Experiment Group
    const tempGroupRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments`,
      headers: { authorization: ownerAuthHeader },
      payload: { code: 'TMP-DEL', name: 'Disposable Group', domain: 'systems' },
    });
    expect(tempGroupRes.statusCode).toBe(201);
    const tempGroupId = JSON.parse(tempGroupRes.body).data.id as string;

    const prematurePermGroup = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${tempGroupId}/permanent`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(prematurePermGroup.statusCode).toBe(404);

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${tempGroupId}`,
      headers: { authorization: ownerAuthHeader },
    });

    const permGroupRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${tempGroupId}/permanent`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(permGroupRes.statusCode).toBe(200);
    expect(JSON.parse(permGroupRes.body).data.permanent).toBe(true);
  });

  it('closes the full Level 4 scientific lifecycle: hypothesis conclusion, SQL facets, MOTPE multi-objective sweeps, Holm-Bonferroni + Hedges g, PGFPlots/SVG figure sync, impact pre-checks, and empty trash', async () => {
    // 1. Hypothesis conclusion governance on Experiment Group
    const concludeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${experimentId}`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        conclusionStatus: 'validated',
        conclusionSummary:
          'LoRA r=16 improves F1 with Holm-Bonferroni p_adj < 0.01 across n=3 seeds.',
      },
    });
    expect(concludeRes.statusCode).toBe(200);
    const concludedGroup = JSON.parse(concludeRes.body).data;
    expect(concludedGroup.conclusionStatus).toBe('validated');
    expect(concludedGroup.conclusionSummary).toContain('Holm-Bonferroni');

    // 2. Server-side SQL facets, paginated/sorted run listing & level-filtered log tailing
    const facetsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/facets?experimentId=${experimentId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(facetsRes.statusCode).toBe(200);
    const facets = JSON.parse(facetsRes.body).data;
    expect(facets.counts.all).toBeGreaterThanOrEqual(3);
    expect(facets.counts.benchmarks).toBeGreaterThanOrEqual(1);

    const pagedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs?experimentId=${experimentId}&sortBy=durationMs&sortDir=asc&limit=2&offset=0`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(pagedRes.statusCode).toBe(200);
    const paged = JSON.parse(pagedRes.body).data;
    expect(paged.items.length).toBeLessThanOrEqual(2);
    expect(paged.total).toBeGreaterThanOrEqual(3);

    const warnLogsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${sdkRunId}/logs?level=warn`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(warnLogsRes.statusCode).toBe(200);
    const warnLogs = JSON.parse(warnLogsRes.body).data as Array<{
      level: string;
    }>;
    expect(warnLogs.length).toBeGreaterThanOrEqual(1);
    expect(warnLogs.every((l) => l.level === 'warn')).toBe(true);

    // 3. Multi-objective ParEGO MOTPE Sweep + Pause/Resume + maxTrials budget enforcement
    const motpeCreateRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'MOTPE F1 vs Latency',
        method: 'bayesian',
        objectiveKey: 'f1',
        objectiveDirection: 'maximize',
        secondaryObjectives: [
          { key: 'latency_ms', direction: 'minimize', weight: 1 },
        ],
        maxTrials: 2,
        searchSpace: {
          rank: { type: 'int', min: 4, max: 32, step: 4 },
          lr: { type: 'float', min: 0.0001, max: 0.01, log: true },
        },
      },
    });
    expect(motpeCreateRes.statusCode).toBe(201);
    const motpeSweepId = JSON.parse(motpeCreateRes.body).data.id as string;

    const pauseRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${motpeSweepId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { status: 'paused' },
    });
    expect(pauseRes.statusCode).toBe(200);
    expect(JSON.parse(pauseRes.body).data.status).toBe('paused');

    const askWhilePaused = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${motpeSweepId}/ask`,
      headers: { authorization: ownerAuthHeader },
      payload: {},
    });
    expect(askWhilePaused.statusCode).toBe(400);

    const resumeRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${motpeSweepId}`,
      headers: { authorization: ownerAuthHeader },
      payload: { status: 'active' },
    });
    expect(resumeRes.statusCode).toBe(200);

    for (const [idx, metrics] of [
      { f1: 0.91, latency_ms: 14 },
      { f1: 0.93, latency_ms: 48 },
    ].entries()) {
      const tRes = await app.inject({
        method: 'POST',
        url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
        headers: { authorization: ownerAuthHeader },
        payload: {
          experimentId,
          sweepId: motpeSweepId,
          name: `motpe-trial-${idx + 1}`,
          status: 'completed',
          hyperparameters: { rank: idx === 0 ? 8 : 32, lr: 0.0002 },
          summaryMetrics: metrics,
        },
      });
      expect(tRes.statusCode).toBe(201);
    }

    const motpeAnalysisRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${motpeSweepId}/analysis`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(motpeAnalysisRes.statusCode).toBe(200);
    const motpeAnalysis = JSON.parse(motpeAnalysisRes.body).data;
    expect(motpeAnalysis.paretoOptimalRunIds).toHaveLength(2);

    const askBudgetExceeded = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps/${motpeSweepId}/ask`,
      headers: { authorization: ownerAuthHeader },
      payload: {},
    });
    expect(askBudgetExceeded.statusCode).toBe(400);

    // 4. Multi-group Holm-Bonferroni FWER + Hedges' g + explicit baselineRunId override
    const familyRunIds: string[] = [];
    for (const s of [1, 2, 3]) {
      for (const [model, f1Base] of [
        ['holm-base', 0.8],
        ['holm-cand-a', 0.92],
        ['holm-cand-b', 0.88],
      ] as const) {
        const r = await app.inject({
          method: 'POST',
          url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
          headers: { authorization: ownerAuthHeader },
          payload: {
            experimentId,
            name: `${model}-seed-${s}`,
            status: 'completed',
            isBaseline: model === 'holm-base' && s === 1,
            hyperparameters: { arch: model, seed: s },
            summaryMetrics: { f1: f1Base + s * 0.003 },
          },
        });
        expect(r.statusCode).toBe(201);
        familyRunIds.push(JSON.parse(r.body).data.id);
      }
    }

    const holmCompareRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/compare`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runIds: familyRunIds,
        baselineRunId: familyRunIds[0],
      },
    });
    expect(holmCompareRes.statusCode).toBe(201);
    const holmCmp = JSON.parse(holmCompareRes.body).data;
    expect(holmCmp.baselineRunId).toBe(familyRunIds[0]);
    const candAGroup = holmCmp.seedGroups.find(
      (g: { hyperparameters: { arch?: string } }) =>
        g.hyperparameters.arch === 'holm-cand-a',
    );
    expect(candAGroup.significance.f1.adjustedPValue).toBeLessThan(0.01);
    expect(candAGroup.significance.f1.hedgesG).toBeGreaterThan(5);

    // 5. Capsule in-browser preview file map
    const capsuleBundleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules/${capsuleId}/bundle`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(capsuleBundleRes.statusCode).toBe(200);
    const capsuleBundle = JSON.parse(capsuleBundleRes.body).data;
    expect(capsuleBundle.files['reproduce.sh']).toContain('git checkout');
    expect(capsuleBundle.files['CITATION.cff']).toContain('cff-version: 1.2.0');

    // 6. Synced Page Figures: export SVG & sync PGFPlots (.tex) to Pages
    const exportSvgRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/export-figure`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runIds: [sdkRunId],
        metricKey: 'loss',
        format: 'svg',
      },
    });
    expect(exportSvgRes.statusCode).toBe(201);
    expect(JSON.parse(exportSvgRes.body).data.content).toContain('<svg ');

    const syncPgfRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-figure-to-page`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        pageId,
        targetFilePath: 'figures/loss-curve.tex',
        runIds: [sdkRunId],
        metricKey: 'loss',
        format: 'pgfplots',
        caption: 'Training Loss Curve',
        label: 'fig:loss_curve',
      },
    });
    expect(syncPgfRes.statusCode).toBe(201);
    const syncedPgf = JSON.parse(syncPgfRes.body).data;
    expect(syncedPgf.action).toBe('created');
    expect(syncedPgf.content).toContain('\\begin{tikzpicture}');
    expect(syncedPgf.latexSnippet).toContain('\\input{figures/loss-curve.tex}');

    const figSyncListRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/page-syncs?pageId=${pageId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(figSyncListRes.statusCode).toBe(200);
    const figSyncItem = (
      JSON.parse(figSyncListRes.body).data as Array<{
        targetPath: string;
        artifactType?: string;
      }>
    ).find((s) => s.targetPath === 'figures/loss-curve.tex');
    expect(figSyncItem?.artifactType).toBe('figure');

    // 7. Deletion impact pre-checks + Empty Trash
    const groupImpactRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/${experimentId}/impact`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(groupImpactRes.statusCode).toBe(200);
    const groupImpact = JSON.parse(groupImpactRes.body).data;
    expect(groupImpact.capsuleCount).toBeGreaterThanOrEqual(1);
    expect(groupImpact.pageSyncCount).toBeGreaterThanOrEqual(2);

    const runImpactRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/impact`,
      headers: { authorization: ownerAuthHeader },
      payload: { runIds: [sdkRunId] },
    });
    expect(runImpactRes.statusCode).toBe(201);
    expect(
      JSON.parse(runImpactRes.body).data.capsuleCount,
    ).toBeGreaterThanOrEqual(1);

    const trashTargetRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'disposable-trash-run',
        status: 'failed',
      },
    });
    expect(trashTargetRes.statusCode).toBe(201);
    const trashRunId = JSON.parse(trashTargetRes.body).data.id as string;

    await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${trashRunId}`,
      headers: { authorization: ownerAuthHeader },
    });

    const emptyTrashRes = await app.inject({
      method: 'DELETE',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/trash`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(emptyTrashRes.statusCode).toBe(200);
    expect(
      JSON.parse(emptyTrashRes.body).data.deletedRuns,
    ).toBeGreaterThanOrEqual(1);

    const checkPurgedRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${trashRunId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(checkPurgedRes.statusCode).toBe(404);
  });

  it('verifies True Level 4 concurrency HPO lock, chunked TSDB M4, JSONB query DSL, multimodal diagnostics, TOST/rliable, RO-Crate attestation, hash-chain audit log, run freeze, prose macros, and installable SDK zip', async () => {
    // 1. Concurrent HPO /ask race test (12 parallel workers racing against maxTrials = 6)
    const raceSweepRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/sweeps`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        experimentId,
        name: 'Parallel Multi-GPU Race Sweep',
        method: 'bayesian',
        objectiveKey: 'f1',
        objectiveDirection: 'maximize',
        maxTrials: 6,
        status: 'active',
        searchSpace: {
          lr: { type: 'log_uniform', min: 0.00001, max: 0.01 },
          dropout: { type: 'uniform', min: 0.05, max: 0.4 },
        },
      },
    });
    expect(raceSweepRes.statusCode).toBe(201);
    const raceSweepId = JSON.parse(raceSweepRes.body).data.id as string;

    const parallelResponses = await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        app.inject({
          method: 'POST',
          url: `/api/v1/experiments/ingest/sweeps/${raceSweepId}/ask`,
          headers: { 'x-experiment-token': sdkToken },
          payload: { runName: `race-worker-${idx + 1}` },
        }),
      ),
    );
    const granted = parallelResponses.filter((r) => r.statusCode === 201);
    const rejected = parallelResponses.filter((r) => r.statusCode === 400);
    expect(granted).toHaveLength(6);
    expect(rejected).toHaveLength(6);
    const trialNumbers = granted
      .map((r) => JSON.parse(r.body).data.trialNumber as number)
      .sort((a, b) => a - b);
    expect(trialNumbers).toEqual([1, 2, 3, 4, 5, 6]);

    // 2. Chunked TSDB (1,000 metric points -> 4 compressed chunks of <=256 points) + exact M4 spike preservation
    const tsdbRunRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/runs',
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        experimentId,
        name: 'ddp-chunked-tsdb-rank0',
        distributedGroup: 'ddp-cluster-job-99',
        worldSize: 4,
        nodeRank: 0,
        benchmarkName: 'imagenet1k',
        hyperparameters: { lr: 0.0003, seed: 11 },
      },
    });
    expect(tsdbRunRes.statusCode).toBe(201);
    const tsdbRunId = JSON.parse(tsdbRunRes.body).data.id as string;

    const ddpWorkerRes = await app.inject({
      method: 'POST',
      url: '/api/v1/experiments/ingest/runs',
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        experimentId,
        name: 'ddp-chunked-tsdb-rank1',
        distributedGroup: 'ddp-cluster-job-99',
        worldSize: 4,
        nodeRank: 1,
        hyperparameters: { lr: 0.0003, seed: 11 },
      },
    });
    expect(ddpWorkerRes.statusCode).toBe(201);

    const thousandPoints = Array.from({ length: 1000 }, (_, step) => ({
      key: 'train_loss',
      step,
      value:
        step === 555 ? 9.875 : Number((1.5 / (1 + step * 0.01)).toFixed(5)),
    }));
    const pushChunkRes = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${tsdbRunId}/metrics`,
      headers: { 'x-experiment-token': sdkToken },
      payload: { points: thousandPoints },
    });
    expect(pushChunkRes.statusCode).toBe(201);

    const storedChunks = await prisma.experimentMetricChunk.count({
      where: { runId: tsdbRunId, key: 'train_loss' },
    });
    expect(storedChunks).toBe(4);

    const m4DownsampledRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${tsdbRunId}/metrics?key=train_loss&maxPoints=80`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(m4DownsampledRes.statusCode).toBe(200);
    const m4Points = JSON.parse(m4DownsampledRes.body).data as Array<{
      step: number;
      value: number;
    }>;
    expect(m4Points.length).toBeLessThanOrEqual(84);
    expect(m4Points.some((p) => p.step === 555 && p.value === 9.875)).toBe(
      true,
    );

    const finishTsdbRes = await app.inject({
      method: 'PATCH',
      url: `/api/v1/experiments/ingest/runs/${tsdbRunId}/finish`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        status: 'completed',
        summaryMetrics: { f1: 0.962, train_loss: 0.136 },
      },
    });
    expect(finishTsdbRes.statusCode).toBe(200);

    // 3. Server-side JSONB metric sort, filterExpr DSL, and collapseDdp
    const dslQueryRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs?experimentId=${experimentId}&sortBy=${encodeURIComponent('metric:f1')}&sortDir=desc&filterExpr=${encodeURIComponent('metrics.f1 > 0.95')}&collapseDdp=true`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(dslQueryRes.statusCode).toBe(200);
    const dslItems = JSON.parse(dslQueryRes.body).data.items as Array<{
      id: string;
      nodeRank: number | null;
    }>;
    expect(dslItems.some((item) => item.id === tsdbRunId)).toBe(true);
    expect(dslItems.every((item) => (item.nodeRank ?? 0) === 0)).toBe(true);

    // 4. Multimodal Diagnostics (confusion matrix, gradient histogram, eval samples + sample diff)
    const evalPushCand = await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${tsdbRunId}/evaluations`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        entries: [
          {
            kind: 'confusion_matrix',
            key: 'val_cm',
            step: 1000,
            payload: {
              labels: ['neg', 'pos'],
              matrix: [
                [48, 2],
                [3, 47],
              ],
            },
          },
          {
            kind: 'histogram',
            key: 'grad/encoder.layer.0',
            step: 1000,
            payload: {
              binEdges: [-0.02, -0.01, 0, 0.01, 0.02],
              counts: [10, 45, 50, 12],
              gradNorm: 0.42,
            },
          },
          {
            kind: 'eval_samples',
            key: 'val_predictions',
            step: 1000,
            payload: {
              samples: [
                {
                  sampleId: 's-1',
                  input: ' कठिन वाक्य ',
                  target: 'positive',
                  prediction: 'positive',
                  correct: true,
                  slice: 'low_resource',
                },
              ],
            },
          },
        ],
      },
    });
    expect(evalPushCand.statusCode).toBe(201);

    await app.inject({
      method: 'POST',
      url: `/api/v1/experiments/ingest/runs/${sdkRunId}/evaluations`,
      headers: { 'x-experiment-token': sdkToken },
      payload: {
        entries: [
          {
            kind: 'eval_samples',
            key: 'val_predictions',
            step: 100,
            payload: {
              samples: [
                {
                  sampleId: 's-1',
                  input: ' कठिन वाक्य ',
                  target: 'positive',
                  prediction: 'negative',
                  correct: false,
                  slice: 'low_resource',
                },
              ],
            },
          },
        ],
      },
    });

    const listEvalsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${tsdbRunId}/evaluations`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(listEvalsRes.statusCode).toBe(200);
    expect(JSON.parse(listEvalsRes.body).data.items).toHaveLength(3);

    const diffSamplesRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/compare-samples`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        baselineRunId: sdkRunId,
        candidateRunId: tsdbRunId,
        slice: 'low_resource',
      },
    });
    expect(diffSamplesRes.statusCode).toBe(201);
    const diffSamplesData = JSON.parse(diffSamplesRes.body).data;
    expect(diffSamplesData.improvements).toBe(1);
    expect(diffSamplesData.entries).toHaveLength(1);

    // 5. Advanced Statistics: TOST Equivalence + Statistical Power + NeurIPS rliable IQM
    const rliableRunIds: string[] = [];
    for (const bench of ['cifar100', 'imagenet1k']) {
      for (const [algo, baseAcc, isBase] of [
        ['vit-baseline', 0.82, true],
        ['vit-proposed', 0.89, false],
      ] as const) {
        for (const seed of [1, 2, 3]) {
          const r = await app.inject({
            method: 'POST',
            url: `/api/v1/spaces/${projectSpaceId}/experiment-runs`,
            headers: { authorization: ownerAuthHeader },
            payload: {
              experimentId,
              name: `${algo}-seed-${seed}`,
              status: 'completed',
              isBaseline: isBase && seed === 1 && bench === 'cifar100',
              benchmarkName: bench,
              hyperparameters: { algo, seed },
              summaryMetrics: { f1: baseAcc + seed * 0.004 },
            },
          });
          expect(r.statusCode).toBe(201);
          rliableRunIds.push(JSON.parse(r.body).data.id as string);
        }
      }
    }

    const powerTostRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/power-tost`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runIds: rliableRunIds,
        metricKey: 'f1',
        relativeMarginPct: 2,
        targetPower: 0.8,
      },
    });
    expect(powerTostRes.statusCode).toBe(201);
    const powerTostData = JSON.parse(powerTostRes.body).data;
    expect(Array.isArray(powerTostData.comparisons)).toBe(true);
    expect(powerTostData.comparisons.length).toBeGreaterThanOrEqual(1);

    const rliableRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/rliable`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runIds: rliableRunIds,
        metricKey: 'f1',
        direction: 'maximize',
      },
    });
    // Link the run before the camera-ready freeze; frozen runs reject metadata
    // mutations, while existing links remain readable after freezing.
    const twoWayLinkCreate = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/work-item-links`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        workItemId,
        entityId: tsdbRunId,
        title: 'ddp-chunked-tsdb-rank0',
      },
    });
    expect(twoWayLinkCreate.statusCode).toBe(201);

    expect(rliableRes.statusCode).toBe(201);
    const rliableData = JSON.parse(rliableRes.body).data;
    expect(rliableData.benchmarks).toEqual(['cifar100', 'imagenet1k']);
    expect(rliableData.methods.length).toBeGreaterThanOrEqual(2);

    // 6. RO-Crate 1.1 Capsule + Cryptographic Attestation + Camera-Ready Run Freeze + Merkle Hash-Chain Audit Log
    const l4CapsuleRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        runId: tsdbRunId,
        name: 'NeurIPS RO-Crate Camera-Ready Capsule',
        freezeSourceRun: true,
      },
    });
    expect(l4CapsuleRes.statusCode).toBe(201);
    const l4CapsuleId = JSON.parse(l4CapsuleRes.body).data.id as string;

    const roBundleRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules/${l4CapsuleId}/bundle`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(roBundleRes.statusCode).toBe(200);
    const roFiles = JSON.parse(roBundleRes.body).data.files as Record<
      string,
      string
    >;
    expect(roFiles['ro-crate-metadata.json']).toContain(
      'https://w3id.org/ro/crate/1.1/context',
    );
    expect(roFiles['verify_repro.py']).toContain('/attest');

    const attestRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/capsules/${l4CapsuleId}/attest`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        observedMetrics: { f1: 0.961, train_loss: 0.137 },
        checksumsPassed: true,
        tolerance: 0.01,
        verifierHost: 'dgx-h100-verifier-01',
      },
    });
    expect(attestRes.statusCode).toBe(201);
    const attestedData = JSON.parse(attestRes.body).data;
    expect(attestedData.status).toBe('verified');
    expect(attestedData.attestationHash).toHaveLength(64);

    const mutateFrozenRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/${tsdbRunId}/metrics`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        points: [{ key: 'train_loss', step: 1001, value: 0.1 }],
      },
    });
    expect(mutateFrozenRes.statusCode).toBe(400);

    const auditLogsRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-governance/audit-logs`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(auditLogsRes.statusCode).toBe(200);
    const auditBody = JSON.parse(auditLogsRes.body).data;
    expect(auditBody.chainValid).toBe(true);
    expect(auditBody.items.length).toBeGreaterThanOrEqual(2);

    // 7. Synced Page Inline LaTeX Prose Macros + 1-click Sync All Page Artifacts
    const syncMacrosRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-macros-to-page`,
      headers: { authorization: ownerAuthHeader },
      payload: {
        pageId,
        runIds: rliableRunIds,
        metricKeys: ['f1'],
        targetFilePath: 'tables/experiments_macros.tex',
      },
    });
    expect(syncMacrosRes.statusCode).toBe(201);
    expect(JSON.parse(syncMacrosRes.body).data.latex).toContain(
      '\\providecommand{\\exp',
    );

    const syncAllRes = await app.inject({
      method: 'POST',
      url: `/api/v1/spaces/${projectSpaceId}/experiment-runs/sync-all-page-artifacts`,
      headers: { authorization: ownerAuthHeader },
      payload: { pageId },
    });
    expect(syncAllRes.statusCode).toBe(201);

    // 8. Downloadable PEP 621 Python Package Zip + Two-way WorkItem -> LinkedRun hydration
    const sdkPkgRes = await app.inject({
      method: 'GET',
      url: '/api/v1/experiments/ingest/sdk/flux-exp-sdk-python.zip',
    });
    expect(sdkPkgRes.statusCode).toBe(200);
    expect(sdkPkgRes.headers['content-type']).toContain('application/zip');
    const unzippedPkg = unzipSync(new Uint8Array(sdkPkgRes.rawPayload));
    expect(strFromU8(unzippedPkg['flux-exp/pyproject.toml'])).toContain(
      'name = "flux-exp"',
    );
    expect(strFromU8(unzippedPkg['flux-exp/flux_exp/cli.py'])).toContain(
      'spool',
    );

    const workItemLinksRes = await app.inject({
      method: 'GET',
      url: `/api/v1/spaces/${projectSpaceId}/experiments/work-item-links?workItemId=${workItemId}`,
      headers: { authorization: ownerAuthHeader },
    });
    expect(workItemLinksRes.statusCode).toBe(200);
    const hydratedLinks = JSON.parse(workItemLinksRes.body).data as Array<{
      workItemId: string;
      linkedRun?: { id: string; name: string } | null;
    }>;
    expect(hydratedLinks).toHaveLength(1);
    expect(hydratedLinks[0].linkedRun?.id).toBe(tsdbRunId);
  });
});
