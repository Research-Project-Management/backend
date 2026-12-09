import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  API_BASE,
  apiOk,
  assertCond,
  FLUX_SPACE_ID,
  rawRequest,
  recordResult,
  runPythonJson,
  type SharedCtx,
} from './usecase-helpers';

export async function runUserStory1AccessAndTokens(
  ctx: SharedCtx,
): Promise<void> {
  const story = 'US-1 Access & Tokens';

  // UC-1.1: Personal vs Project Space Isolation
  const personalExps = await apiOk<
    Array<{ id: string; code: string; name: string }>
  >('/api/v1/spaces/personal/experiments', { token: ctx.ownerJwt });
  let personalExp = personalExps.find((e) => e.code === 'EXP-PRIV-UC');
  if (!personalExp) {
    personalExp = await apiOk<{ id: string; code: string; name: string }>(
      '/api/v1/spaces/personal/experiments',
      {
        method: 'POST',
        token: ctx.ownerJwt,
        body: {
          code: 'EXP-PRIV-UC',
          name: 'Personal Private Scratchpad',
          domain: 'ai-ml',
          hypothesis:
            'Private ablation runs must remain invisible to project members.',
        },
      },
    );
  }

  const personalRun = await apiOk<{ id: string; name: string }>(
    '/api/v1/spaces/personal/experiment-runs',
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        experimentId: personalExp.id,
        name: 'personal-isolation-baseline',
        status: 'completed',
        device: 'RTX 4090 Local',
        hyperparameters: { lr: 0.0003, seed: 42 },
        summaryMetrics: { val_acc: 0.874, val_loss: 0.312 },
        tags: ['personal', 'isolation-check'],
      },
    },
  );

  const crossRead = await rawRequest(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${personalRun.id}`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    crossRead.status === 404,
    `Expected 404 for cross-space run lookup, got ${crossRead.status}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-1.1 Space Isolation',
    `Personal run ${personalRun.id.slice(0, 8)} returned 404 in Project space`,
  );

  // UC-1.2: Reviewer Read-Only RBAC & Private Personal Space Denial
  const reviewerReadFlux = await rawRequest(
    `/api/v1/spaces/${FLUX_SPACE_ID}/experiments`,
    { token: ctx.reviewerJwt },
  );
  assertCond(
    reviewerReadFlux.status === 200,
    `Reviewer should read FLUX experiments (200), got ${reviewerReadFlux.status}`,
  );
  const reviewerWriteFlux = await rawRequest(
    `/api/v1/spaces/${FLUX_SPACE_ID}/experiments`,
    {
      method: 'POST',
      token: ctx.reviewerJwt,
      body: { code: 'FORBID-RBAC', name: 'Should Block Reviewer' },
    },
  );
  assertCond(
    reviewerWriteFlux.status === 403,
    `Expected 403 when reviewer writes experiment, got ${reviewerWriteFlux.status}`,
  );
  const reviewerPersonalOther = await rawRequest(
    `/api/v1/spaces/${ctx.ownerUserId}/experiments`,
    { token: ctx.reviewerJwt },
  );
  assertCond(
    reviewerPersonalOther.status === 403,
    `Expected 403 accessing another user personal space, got ${reviewerPersonalOther.status}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-1.2 Reviewer RBAC',
    'Reviewer read=200, write=403, foreign personal space=403',
  );

  // UC-1.3: Token Issue, Immediate Cache Eviction on Revoke, and Malformed Rejection
  const eph = await apiOk<{ id: string; token: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/tokens`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: { name: `uc-ephemeral-${Date.now()}` },
    },
  );
  const validProbe = await rawRequest<{ id: string }>(
    '/api/v1/experiments/ingest/runs',
    {
      method: 'POST',
      sdkToken: eph.token,
      body: {
        experimentId: ctx.edgeExpId,
        name: 'uc-token-probe-run',
        summaryMetrics: { val_acc: 0.7 },
      },
    },
  );
  assertCond(validProbe.status === 201, `Expected 201 on valid SDK token`);
  await rawRequest(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${validProbe.data.id}`,
    { method: 'DELETE', token: ctx.ownerJwt },
  );

  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/tokens/${eph.id}`,
    { method: 'DELETE', token: ctx.ownerJwt },
  );
  const revokedProbe = await rawRequest('/api/v1/experiments/ingest/runs', {
    method: 'POST',
    sdkToken: eph.token,
    body: { experimentId: ctx.edgeExpId, name: 'should-fail-revoked' },
  });
  assertCond(
    revokedProbe.status === 401,
    `Expected 401 immediately after token revocation, got ${revokedProbe.status}`,
  );
  const malformedProbe = await rawRequest('/api/v1/experiments/ingest/runs', {
    method: 'POST',
    sdkToken: 'bad_prefix_123',
    body: { experimentId: ctx.edgeExpId, name: 'should-fail-bad' },
  });
  assertCond(
    malformedProbe.status === 401,
    `Expected 401 on malformed token, got ${malformedProbe.status}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-1.3 Token Revocation',
    'Valid=201 -> Revoked=401 (LRU evicted) -> Malformed=401',
  );
}

export async function runUserStory2SdkResilience(ctx: SharedCtx): Promise<{
  chunkedRunId: string;
  crashRunId: string;
  specialCharRunId: string;
}> {
  const story = 'US-2 SDK Resilience';

  // UC-2.1: DDP Rank-2 NoOp Guard + Rank-0 Canonical Init
  const ddpNoop = runPythonJson<{ isNoop: boolean; runId: string }>(
    ctx.tmpDir,
    'uc_ddp_noop.py',
    `
import json, flux_exp
with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="UC-DDP-Worker", token="${ctx.sdkToken}", base_url="${API_BASE}", rank_zero_only=True) as run:
    run.log({"loss": 0.9}, step=1)
    art = run.log_artifact(__file__)
print(json.dumps({"isNoop": run.is_noop, "runId": run.id, "skipped": art.get("skipped")}))
`.trim(),
    {
      RANK: '2',
      WORLD_SIZE: '4',
      MASTER_ADDR: '127.0.0.1',
      MASTER_PORT: '29501',
    },
  );
  assertCond(
    ddpNoop.isNoop === true,
    'DDP RANK=2 must return NoOpWorkerFluxRun',
  );

  const ddpRank0 = runPythonJson<{ isNoop: boolean; runId: string }>(
    ctx.tmpDir,
    'uc_ddp_rank0.py',
    `
import json, flux_exp
with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="UC-DDP-ResNet-World4", token="${ctx.sdkToken}", base_url="${API_BASE}", rank_zero_only=True, hyperparameters={"world_size": 4, "lr": 0.001}, tags=["ddp", "rank-0"]) as run:
    run.log({"val_acc": 0.884}, step=1)
print(json.dumps({"isNoop": run.is_noop, "runId": run.id}))
`.trim(),
    {
      RANK: '0',
      WORLD_SIZE: '4',
      MASTER_ADDR: '127.0.0.1',
      MASTER_PORT: '29501',
    },
  );
  assertCond(ddpRank0.isNoop === false, 'DDP RANK=0 must create canonical run');
  const ddpCreated = await apiOk<{ worldSize: number; nodeRank: number }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${ddpRank0.runId}`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    ddpCreated.worldSize === 4 && ddpCreated.nodeRank === 0,
    `Expected worldSize=4 nodeRank=0, got ${JSON.stringify(ddpCreated)}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-2.1 DDP Rank Guard',
    `RANK=2 -> NoOp proxy; RANK=0 -> worldSize=${ddpCreated.worldSize}`,
  );

  // UC-2.2: Uncaught CUDA OOM Crash Capture
  const crashOut = runPythonJson<{ runId: string }>(
    ctx.tmpDir,
    'uc_cuda_oom.py',
    `
import json, flux_exp
run_id = ""
try:
    with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="UC-Crash-CUDA-OOM", token="${ctx.sdkToken}", base_url="${API_BASE}", hyperparameters={"batch_size": 512, "fp16": False}, tags=["crash-test", "cuda-oom"]) as run:
        run_id = run.id
        for s in range(1, 6):
            run.log({"train_loss": round(1.8 - s * 0.15, 4), "val_acc": round(0.51 + s * 0.04, 4)}, step=s)
        run.log_eval_samples("oom_precrash_samples", rows=[{"id": "pre_1", "prompt": "7*8?", "groundTruth": 56, "output": 56, "slice": "arithmetic"}, {"id": "pre_2", "prompt": "12*12?", "groundTruth": 144, "output": 142, "slice": "arithmetic"}, {"sample_id": "pre_3", "input": "Null pred edge", "target": "ok", "prediction": None, "slice": "null-edge"}], step=5)
        raise RuntimeError("CUDA out of memory: Tried to allocate 4.00 GiB")
except RuntimeError:
    pass
print(json.dumps({"runId": run_id}))
`.trim(),
    {
      FLUX_SIMULATED_PLATFORM: 'google_colab',
      FLUX_DEVICE_OVERRIDE: 'Tesla T4 (16 GB VRAM)',
    },
  );
  const crashedRun = await apiOk<{ status: string; exitReason: string | null }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${crashOut.runId}`,
    { token: ctx.ownerJwt },
  );
  const crashLogs = await apiOk<Array<{ level: string; message: string }>>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${crashOut.runId}/logs?level=error`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    crashedRun.status === 'failed',
    `Expected crashed status=failed, got ${crashedRun.status}`,
  );
  assertCond(
    crashedRun.exitReason === 'RuntimeError',
    `Expected exitReason=RuntimeError, got ${crashedRun.exitReason}`,
  );
  assertCond(
    crashLogs.some((l) => l.message.includes('CUDA out of memory')),
    'Expected error console log containing RuntimeError traceback',
  );
  recordResult(
    ctx.results,
    story,
    'UC-2.2 Crash Recovery',
    `Auto-marked status=failed, exitReason=${crashedRun.exitReason}, traceback logged`,
  );

  // UC-2.3: Network Outage Offline JSONL Spool + Reconnect Recovery
  const spoolRes = runPythonJson<{
    runId: string;
    spoolFileExistedDuringOutage: boolean;
    spoolBytesDuringOutage: number;
    spoolExistsAfterFinish: boolean;
  }>(
    ctx.tmpDir,
    'uc_offline_spool.py',
    `
import json, flux_exp
from pathlib import Path
with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="UC-Offline-Spool-Recovery", token="${ctx.sdkToken}", base_url="${API_BASE}", flush_interval=60.0) as run:
    good_url = run.transport.ingest_url
    run.transport.ingest_url = "http://127.0.0.1:19999/api/v1/experiments/ingest"
    for s in range(1, 11):
        run.log({"val_acc": round(0.60 + s * 0.025, 4), "loss": round(0.95 - s * 0.05, 4)}, step=s)
    run.log_text("Buffered locally while cluster egress proxy was offline", level="warn")
    run.flush(max_retries=0)
    spool_path = Path(run._spool.path)
    existed_during = spool_path.exists()
    bytes_during = spool_path.stat().st_size if existed_during else 0
    run.transport.ingest_url = good_url
    run.flush(max_retries=2)
    exists_after = spool_path.exists()
print(json.dumps({"runId": run.id, "spoolFileExistedDuringOutage": existed_during, "spoolBytesDuringOutage": bytes_during, "spoolExistsAfterFinish": exists_after}))
`.trim(),
  );
  assertCond(
    spoolRes.spoolFileExistedDuringOutage &&
      spoolRes.spoolBytesDuringOutage > 0,
    'Offline JSONL spool file must retain records during network outage',
  );
  assertCond(
    spoolRes.spoolExistsAfterFinish === false,
    'JSONL spool file should unlink cleanly after full recovery flush',
  );
  const recoveredPts = await apiOk<Array<{ step: number }>>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${spoolRes.runId}/metrics?key=val_acc`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    recoveredPts.length === 10,
    `Expected all 10 spooled steps to arrive after reconnect, got ${recoveredPts.length}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-2.3 Offline Spool',
    `Spool buffered ${spoolRes.spoolBytesDuringOutage}B offline and recovered ${recoveredPts.length} steps`,
  );

  // UC-2.4: Boundary Telemetry (320-step M4 downsampling, Tag Normalization, Special Chars, Invalid Transition)
  const chunkRes = runPythonJson<{ runId: string }>(
    ctx.tmpDir,
    'uc_chunked_special.py',
    `
import json, flux_exp
raw_tags = ["  LoRA  ", "lora", "EDGE_CASE", "x" * 45] + [f"tag_{i}" for i in range(25)]
with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="ViT-B/16_α #1 (100% & ~2^3) \\\\path", token="${ctx.sdkToken}", base_url="${API_BASE}", tags=raw_tags, hyperparameters={"arch": "vit_b16", "seed": 1}, flush_interval=60.0) as run:
    for s in range(1, 321):
        run.log({"val_acc_%": round(0.75 + 0.16 * (s / 320.0), 4), "latency_ms": 14.2}, step=s)
print(json.dumps({"runId": run.id}))
`.trim(),
  );
  const chunkedRun = await apiOk<{ tags: string[] }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${chunkRes.runId}`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    chunkedRun.tags.length === 20 &&
      chunkedRun.tags.every((t) => t.length <= 32),
    `Expected <= 20 normalized tags <= 32 chars, got count=${chunkedRun.tags.length}`,
  );
  const m4Pts = await apiOk<Array<{ step: number }>>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${chunkRes.runId}/metrics?key=${encodeURIComponent('val_acc_%')}&maxPoints=120`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    m4Pts.length > 0 && m4Pts.length <= 124,
    `Expected TSDB M4 downsampled points <= 124, got ${m4Pts.length}`,
  );
  const invalidTransition = await rawRequest(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${chunkRes.runId}`,
    { method: 'PATCH', token: ctx.ownerJwt, body: { status: 'running' } },
  );
  assertCond(
    invalidTransition.status === 400,
    `Expected 400 on completed -> running transition, got ${invalidTransition.status}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-2.4 Boundaries & M4',
    `320 steps downsampled to ${m4Pts.length} pts; tags capped=${chunkedRun.tags.length}; completed->running=400`,
  );

  return {
    chunkedRunId: chunkRes.runId,
    crashRunId: crashOut.runId,
    specialCharRunId: chunkRes.runId,
  };
}

export async function runUserStory3HpoBudgetAndAsha(
  ctx: SharedCtx,
): Promise<void> {
  const story = 'US-3 HPO & ASHA';

  // UC-3.1 & UC-3.2: Sweep maxTrials=3 Cap, Concurrent Constant-Liar Ask, ASHA Early Pruning, 0-Trial Safety
  const emptySweep = await apiOk<{ id: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        experimentId: ctx.edgeExpId,
        name: `UC-Empty-Sweep-${Date.now().toString().slice(-4)}`,
        method: 'random',
        objectiveKey: 'val_acc',
        objectiveDirection: 'maximize',
        maxTrials: 2,
        searchSpace: { lr: { type: 'float', min: 1e-4, max: 1e-2, log: true } },
      },
    },
  );
  const emptyAnalysis = await apiOk<{
    trialCount: number;
    bestValue: number | null;
  }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${emptySweep.id}/analysis`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    emptyAnalysis.trialCount === 0 && emptyAnalysis.bestValue === null,
    'Zero-trial sweep analysis must return clean null bestValue',
  );
  await rawRequest(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${emptySweep.id}`,
    { method: 'DELETE', token: ctx.ownerJwt },
  );

  const sweep = await apiOk<{ id: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        experimentId: ctx.edgeExpId,
        name: `UC-Edge-HPO-Budget-${Date.now().toString().slice(-4)}`,
        method: 'bayesian',
        objectiveKey: 'val_acc',
        objectiveDirection: 'maximize',
        maxTrials: 3,
        searchSpace: {
          lr: { type: 'float', min: 1e-4, max: 1e-2, log: true },
          heads: { type: 'categorical', choices: [4, 8, 16] },
        },
        prunerConfig: { enabled: true, minResource: 2, reductionFactor: 2 },
      },
    },
  );

  // Allocate two concurrent pending trials (Constant-Liar diversity) and finish both strongly
  const [ask1, ask2] = await Promise.all([
    apiOk<{ runId: string; hyperparameters: Record<string, unknown> }>(
      `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${sweep.id}/ask`,
      { method: 'POST', token: ctx.ownerJwt, body: { tags: ['uc-trial-1'] } },
    ),
    apiOk<{ runId: string; hyperparameters: Record<string, unknown> }>(
      `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${sweep.id}/ask`,
      { method: 'POST', token: ctx.ownerJwt, body: { tags: ['uc-trial-2'] } },
    ),
  ]);
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${ask1.runId}/metrics`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        points: [
          { key: 'val_acc', step: 2, value: 0.88 },
          { key: 'val_acc', step: 4, value: 0.91 },
        ],
      },
    },
  );
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${ask2.runId}/metrics`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        points: [
          { key: 'val_acc', step: 2, value: 0.86 },
          { key: 'val_acc', step: 4, value: 0.89 },
        ],
      },
    },
  );
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/${ask1.runId}`, {
    method: 'PATCH',
    token: ctx.ownerJwt,
    body: { status: 'completed', summaryMetrics: { val_acc: 0.91 } },
  });
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/${ask2.runId}`, {
    method: 'PATCH',
    token: ctx.ownerJwt,
    body: { status: 'completed', summaryMetrics: { val_acc: 0.89 } },
  });

  // Trial 3 triggers ASHA pruning at rung 2 via real Python SDK
  const prunedRes = runPythonJson<{ runId: string; prunedAtStep: boolean }>(
    ctx.tmpDir,
    'uc_asha_prune.py',
    `
import json, flux_exp
pruned = False
with flux_exp.ask_sweep("${sweep.id}", token="${ctx.sdkToken}", base_url="${API_BASE}", tags=["uc-asha-prune"], flush_interval=60.0) as trial:
    trial.log({"val_acc": 0.42}, step=2)
    trial.flush()
    pruned = trial.should_prune
print(json.dumps({"runId": trial.id, "prunedAtStep": pruned}))
`.trim(),
  );
  assertCond(
    prunedRes.prunedAtStep === true,
    'Trial 3 must be pruned by ASHA at step 2',
  );
  const prunedRun = await apiOk<{ status: string; exitReason: string | null }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${prunedRes.runId}`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    prunedRun.status === 'cancelled' && prunedRun.exitReason === 'pruned_asha',
    `Expected cancelled/pruned_asha, got ${prunedRun.status}/${prunedRun.exitReason}`,
  );

  // 4th ask exceeds maxTrials=3 -> 400
  const excessAsk = await rawRequest(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${sweep.id}/ask`,
    { method: 'POST', token: ctx.ownerJwt, body: {} },
  );
  assertCond(
    excessAsk.status === 400,
    `Expected 400 when maxTrials=3 exceeded, got ${excessAsk.status}`,
  );
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${sweep.id}`,
    { method: 'PATCH', token: ctx.ownerJwt, body: { status: 'completed' } },
  );
  const sweepStats = await apiOk<{ trialCount: number; prunedCount: number }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/sweeps/${sweep.id}/analysis`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    sweepStats.trialCount === 3 && sweepStats.prunedCount === 1,
    'Expected 3 trials & 1 ASHA prune',
  );
  fs.writeFileSync(path.join(ctx.tmpDir, '.us3_done'), 'ok', 'utf8');
  recordResult(
    ctx.results,
    story,
    'UC-3.1/3.2 Budget & ASHA',
    `Concurrent ask OK; Trial 3 pruned_asha; 4th ask=400; 0-trial analysis safe`,
  );
}
