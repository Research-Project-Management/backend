import 'dotenv/config';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  API_BASE,
  apiOk,
  assertCond,
  FLUX_SPACE_ID,
  loginAs,
  rawRequest,
  recordResult,
  requireHealthcheckEnv,
  runPythonJson,
  type SharedCtx,
  TEPO_SYNC_PAGE_ID,
  TEPO_SPACE_ID,
} from './experiments-seed/usecase-helpers';
import {
  runUserStory1AccessAndTokens,
  runUserStory2SdkResilience,
  runUserStory3HpoBudgetAndAsha,
} from './experiments-seed/usecase-scenarios-part1';

async function runUserStory4CompareAndDrift(
  ctx: SharedCtx,
  specialCharRunId: string,
  crashRunId: string,
): Promise<void> {
  const story = 'US-4 Compare & Drift';

  // UC-4.1: Disjoint Metrics, Zero-Variance Seeds, TOST Underpowered Guard, LaTeX Escaping & Alias Sample Diff
  const b1 = await apiOk<{ id: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        experimentId: ctx.edgeExpId,
        name: 'ResNet_50 #1 & ~Base-seed1',
        status: 'completed',
        isBaseline: true,
        hyperparameters: { arch: 'resnet', seed: 1 },
        summaryMetrics: { 'val_acc_%': 0.84 },
      },
    },
  );
  const b2 = await apiOk<{ id: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        experimentId: ctx.edgeExpId,
        name: 'ResNet_50 #1 & ~Base-seed2',
        status: 'completed',
        isBaseline: true,
        hyperparameters: { arch: 'resnet', seed: 2 },
        summaryMetrics: { 'val_acc_%': 0.84 },
      },
    },
  );
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${b1.id}/evaluations`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        entries: [
          {
            kind: 'eval_samples',
            key: 'gsm8k_alias_suite',
            step: 10,
            payload: {
              samples: [
                {
                  id: 'gsm_01',
                  prompt: '15*3?',
                  groundTruth: 45,
                  output: 45,
                  slice: 'arithmetic',
                },
                {
                  id: 'gsm_02',
                  prompt: '90-18?',
                  groundTruth: 72,
                  output: 70,
                  slice: 'unit_conv',
                },
              ],
            },
          },
        ],
      },
    },
  );
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${specialCharRunId}/evaluations`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        entries: [
          {
            kind: 'eval_samples',
            key: 'gsm8k_alias_suite',
            step: 10,
            payload: {
              samples: [
                {
                  id: 'gsm_01',
                  prompt: '15*3?',
                  groundTruth: 45,
                  output: 45,
                  slice: 'arithmetic',
                },
                {
                  id: 'gsm_02',
                  prompt: '90-18?',
                  groundTruth: 72,
                  output: 72,
                  slice: 'unit_conv',
                },
              ],
            },
          },
        ],
      },
    },
  );

  const cmp = await apiOk<{
    rows: Array<{
      runId: string;
      cells: Record<string, { value: number | null }>;
    }>;
  }>(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/compare`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: { runIds: [b1.id, b2.id, specialCharRunId, crashRunId] },
  });
  const baseRow = cmp.rows.find((r) => r.runId === b1.id);
  assertCond(
    baseRow?.cells.latency_ms?.value === null,
    'Disjoint latency_ms cell must be null',
  );

  const tost = await apiOk<{
    comparisons: Array<{ tost: unknown }>;
  }>(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/power-tost`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: {
      runIds: [b1.id, b2.id, specialCharRunId],
      metricKey: 'val_acc_%',
    },
  });
  assertCond(
    tost.comparisons.every((c) => c.tost === null),
    'Groups with n < 3 seeds must guard TOST with null',
  );

  const sampleDiff = await apiOk<{
    improvements: number;
    totalMatched: number;
  }>(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/compare-samples`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: { baselineRunId: b1.id, candidateRunId: specialCharRunId },
  });
  assertCond(
    sampleDiff.totalMatched === 2 && sampleDiff.improvements === 1,
    `Expected 2 matched / 1 improvement on alias samples, got ${JSON.stringify(sampleDiff)}`,
  );

  const exportedTex = await apiOk<{ latex: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/export-latex`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        runIds: [b1.id, b2.id, specialCharRunId],
        metricKeys: ['val_acc_%', 'latency_ms'],
        style: 'booktabs',
        caption: '100% & ~check^2 \\path',
        groupBySeed: true,
      },
    },
  );
  assertCond(
    exportedTex.latex.includes('val\\_acc\\_\\%') &&
      !exportedTex.latex.includes('\\textbackslash\\{\\}'),
    'LaTeX export must cleanly escape special chars once',
  );
  recordResult(
    ctx.results,
    story,
    'UC-4.1 Compare & Escaping',
    `Disjoint metrics=null, n<3 TOST guarded, sampleDiff +${sampleDiff.improvements}, LaTeX escaped cleanly`,
  );

  // UC-4.2: Page Sync Drift State Machine + Pre-Delete Impact Check
  // Keep repeated local healthcheck runs isolated from an earlier sync node.
  const targetPath = `tables/uc_edge_drift_${Date.now()}.tex`;
  const sync1 = await apiOk<{ syncId: string; path: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/sync-to-page`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        pageId: TEPO_SYNC_PAGE_ID,
        runIds: [b1.id, specialCharRunId],
        metricKeys: ['val_acc_%'],
        style: 'booktabs',
        label: 'tab:uc_edge_drift',
        targetFilePath: targetPath,
      },
    },
  );
  const fetchSync = async () => {
    const all = await apiOk<
      Array<{ id: string; driftStatus: string; targetPath: string }>
    >(
      `/api/v1/spaces/${ctx.spaceId}/experiment-runs/page-syncs?pageId=${TEPO_SYNC_PAGE_ID}`,
      { token: ctx.ownerJwt },
    );
    const hit = all.find(
      (s) => s.id === sync1.syncId || s.targetPath === sync1.path,
    );
    assertCond(hit, `Page sync ${sync1.path} not found`);
    return hit;
  };
  assertCond(
    (await fetchSync()).driftStatus === 'up_to_date',
    'Initial sync should be up_to_date',
  );

  // Edit metric -> metrics_changed
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/${b1.id}`, {
    method: 'PATCH',
    token: ctx.ownerJwt,
    body: { summaryMetrics: { 'val_acc_%': 0.855 } },
  });
  assertCond(
    (await fetchSync()).driftStatus === 'metrics_changed',
    'Expected driftStatus=metrics_changed after editing synced run metric',
  );

  // Re-sync -> up_to_date
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/sync-to-page`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: {
      pageId: TEPO_SYNC_PAGE_ID,
      runIds: [b1.id, specialCharRunId],
      metricKeys: ['val_acc_%'],
      style: 'booktabs',
      label: 'tab:uc_edge_drift',
      targetFilePath: targetPath,
    },
  });
  assertCond(
    (await fetchSync()).driftStatus === 'up_to_date',
    'Re-sync must clear drift',
  );

  // Stronger newer SOTA run -> new_sota_available
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: {
      experimentId: ctx.edgeExpId,
      name: 'UC-Drift-New-SOTA-097',
      status: 'completed',
      isSota: true,
      summaryMetrics: { 'val_acc_%': 0.972 },
    },
  });
  assertCond(
    (await fetchSync()).driftStatus === 'new_sota_available',
    'Expected driftStatus=new_sota_available after stronger run completes',
  );

  // Impact check -> warns referencing synced page path
  const impact = await apiOk<{
    pageSyncCount: number;
    affectedPaths: string[];
  }>(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/impact`, {
    method: 'POST',
    token: ctx.ownerJwt,
    body: { runIds: [b1.id] },
  });
  assertCond(
    impact.pageSyncCount >= 1 && impact.affectedPaths.includes(targetPath),
    `Expected impact check to include ${targetPath}, got ${JSON.stringify(impact)}`,
  );

  // Trash synced non-frozen run -> trashed_run -> Restore -> recovers cleanly
  await apiOk(`/api/v1/spaces/${ctx.spaceId}/experiment-runs/${b1.id}`, {
    method: 'DELETE',
    token: ctx.ownerJwt,
  });
  assertCond(
    (await fetchSync()).driftStatus === 'trashed_run',
    'Expected driftStatus=trashed_run when synced run moves to trash',
  );
  await apiOk(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${b1.id}/restore`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
    },
  );
  assertCond(
    (await fetchSync()).driftStatus !== 'trashed_run',
    'Restoring trashed run must clear trashed_run drift',
  );

  recordResult(
    ctx.results,
    story,
    'UC-4.2 Page Sync Drift',
    'up_to_date -> metrics_changed -> up_to_date -> new_sota_available -> impact warning -> trashed_run -> restored',
  );
}

async function runUserStory5GovernanceAndAudit(ctx: SharedCtx): Promise<void> {
  const story = 'US-5 Freeze, CAS & Audit';

  // UC-5.1: Python SDK CAS Artifact Deduplication on Identical Binary
  const uniqueBlobPath = path.join(ctx.tmpDir, 'uc_cas_weights.bin');
  fs.writeFileSync(
    uniqueBlobPath,
    Buffer.from(
      `FLUX-CAS-EDGE-${Date.now()}-${Math.random().toString(36)}`,
      'utf8',
    ),
  );
  const casOut = runPythonJson<{
    runId: string;
    firstMode: string;
    secondMode: string;
    secondDeduplicated: boolean;
  }>(
    ctx.tmpDir,
    'uc_cas_dedup.py',
    `
import json, flux_exp
with flux_exp.init(experiment_id="${ctx.edgeExpId}", name="UC-Camera-Ready-Frozen-Run", token="${ctx.sdkToken}", base_url="${API_BASE}", hyperparameters={"arch": "vit_large", "seed": 42}) as run:
    run.log({"val_acc": 0.9512, "val_loss": 0.141}, step=1)
    first = run.log_artifact(r"${uniqueBlobPath.replace(/\\/g, '\\\\')}", kind="checkpoint", name="uc-vit-ckpt", version="v1")
    second = run.log_artifact(r"${uniqueBlobPath.replace(/\\/g, '\\\\')}", kind="checkpoint", name="uc-vit-ckpt", version="v2")
    run.summary_metrics.update({"val_acc": 0.9512, "val_loss": 0.141})
print(json.dumps({
    "runId": run.id,
    "firstMode": first.get("mode", "uploaded"),
    "secondMode": second.get("mode", ""),
    "secondDeduplicated": bool(second.get("deduplicated"))
}))
`.trim(),
  );
  assertCond(
    casOut.secondDeduplicated && casOut.secondMode === 'instant_cas',
    `Expected 2nd identical artifact upload to hit instant_cas, got ${JSON.stringify(casOut)}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-5.1 S3 CAS Dedup',
    `1st upload mode=${casOut.firstMode}; 2nd identical SHA-256 -> instant_cas deduplicated=true`,
  );

  // UC-5.2: Capsule Creation + Camera-Ready Freeze Immutability Guards
  const capsule = await apiOk<{ id: string; name: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/capsules`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        runId: casOut.runId,
        name: `UC-Camera-Ready-Capsule-${Date.now().toString().slice(-4)}`,
        baseImage: 'nvcr.io/nvidia/pytorch:24.08-py3',
        pythonVersion: '3.13',
        freezeSourceRun: true,
      },
    },
  );
  const frozenRun = await apiOk<{ isFrozen: boolean }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    frozenRun.isFrozen === true,
    'Source run must be frozen after freezeSourceRun=true',
  );

  const [patchMetricRes, postPointRes, postLogRes, deleteRes, starRes] =
    await Promise.all([
      rawRequest(
        `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}`,
        {
          method: 'PATCH',
          token: ctx.ownerJwt,
          body: { summaryMetrics: { val_acc: 0.9999 } },
        },
      ),
      rawRequest(
        `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}/metrics`,
        {
          method: 'POST',
          token: ctx.ownerJwt,
          body: { points: [{ key: 'val_acc', step: 99, value: 0.99 }] },
        },
      ),
      rawRequest(
        `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}/logs`,
        {
          method: 'POST',
          token: ctx.ownerJwt,
          body: { entries: [{ level: 'info', message: 'mutated log' }] },
        },
      ),
      rawRequest(
        `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}`,
        {
          method: 'DELETE',
          token: ctx.ownerJwt,
        },
      ),
      rawRequest(
        `/api/v1/spaces/${ctx.spaceId}/experiment-runs/${casOut.runId}`,
        {
          method: 'PATCH',
          token: ctx.ownerJwt,
          body: { isStarred: true },
        },
      ),
    ]);
  assertCond(
    patchMetricRes.status === 400 &&
      postPointRes.status === 400 &&
      postLogRes.status === 400 &&
      deleteRes.status === 400,
    `Frozen run mutations must return 400, got patch=${patchMetricRes.status} pts=${postPointRes.status} log=${postLogRes.status} del=${deleteRes.status}`,
  );
  assertCond(
    starRes.status === 200,
    `Non-scientific isStarred toggle on frozen run should succeed (200), got ${starRes.status}`,
  );
  recordResult(
    ctx.results,
    story,
    'UC-5.2 Freeze Guard',
    'PATCH metrics/POST metrics/POST logs/DELETE all blocked (400); star toggle=200',
  );

  // UC-5.3: Failed Attestation (Out-of-Tolerance & Bad Checksum) + Verified Attestation + Merkle Audit Chain
  const failDrift = await apiOk<{ status: string; metricsPassed: boolean }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/capsules/${capsule.id}/attest`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        observedMetrics: { val_acc: 0.71, val_loss: 0.65 },
        checksumsPassed: true,
        tolerance: 0.02,
        verifierHost: 'adversarial-repro-node',
      },
    },
  );
  assertCond(
    failDrift.status === 'failed' && failDrift.metricsPassed === false,
    `Out-of-tolerance attestation must fail, got ${JSON.stringify(failDrift)}`,
  );

  const failChecksum = await apiOk<{
    status: string;
    checksumsPassed: boolean;
  }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/capsules/${capsule.id}/attest`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        observedMetrics: { val_acc: 0.951, val_loss: 0.141 },
        checksumsPassed: false,
        tolerance: 0.02,
        verifierHost: 'corrupt-sha256-node',
      },
    },
  );
  assertCond(
    failChecksum.status === 'failed' && failChecksum.checksumsPassed === false,
    'Corrupted checksums must fail capsule attestation',
  );

  const passAttest = await apiOk<{ status: string; attestationHash: string }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/capsules/${capsule.id}/attest`,
    {
      method: 'POST',
      token: ctx.ownerJwt,
      body: {
        observedMetrics: { val_acc: 0.9508, val_loss: 0.1415 },
        checksumsPassed: true,
        tolerance: 0.02,
        verifierHost: 'verified-cluster-node',
      },
    },
  );
  assertCond(
    passAttest.status === 'verified',
    `Faithful reproduction must pass attestation, got ${JSON.stringify(passAttest)}`,
  );

  const audit = await apiOk<{
    chainValid: boolean;
    brokenAtIndex: number | null;
    totalEntries: number;
    items: Array<{ action: string }>;
  }>(
    `/api/v1/spaces/${ctx.spaceId}/experiment-governance/audit-logs?limit=50`,
    { token: ctx.ownerJwt },
  );
  assertCond(
    audit.chainValid === true && audit.brokenAtIndex === null,
    `Audit Merkle chain invalid: ${JSON.stringify(audit)}`,
  );
  const actions = new Set(audit.items.map((i) => i.action));
  assertCond(
    actions.has('capsule.created_and_run_frozen') &&
      actions.has('capsule.attested.failed') &&
      actions.has('capsule.attested.verified'),
    'Audit ledger must capture freeze + failed + verified capsule events',
  );
  recordResult(
    ctx.results,
    story,
    'UC-5.3 Attest & Merkle',
    `drift=failed, bad_checksum=failed, exact=verified; SHA-256 chainValid=true (${audit.totalEntries} entries)`,
  );
}

async function main() {
  console.log(
    `🔎 Running Live Experiment User Stories & Edge-Case Matrix at ${API_BASE}...`,
  );
  const owner = await loginAs(
    requireHealthcheckEnv('FLUX_HEALTHCHECK_OWNER_EMAIL'),
    requireHealthcheckEnv('FLUX_HEALTHCHECK_OWNER_PASSWORD'),
  );
  const reviewer = await loginAs(
    requireHealthcheckEnv('FLUX_HEALTHCHECK_REVIEWER_EMAIL'),
    requireHealthcheckEnv('FLUX_HEALTHCHECK_REVIEWER_PASSWORD'),
  );
  if (!FLUX_SPACE_ID) {
    throw new Error('FLUX_SPACE_ID is required for the live use-case verifier');
  }

  const existingGroups = await apiOk<Array<{ id: string; code: string }>>(
    `/api/v1/spaces/${TEPO_SPACE_ID}/experiments`,
    { token: owner.jwt },
  );
  let edgeGroup = existingGroups.find((g) => g.code === 'EXP-EDGE-QA');
  if (!edgeGroup) {
    edgeGroup = await apiOk<{ id: string; code: string }>(
      `/api/v1/spaces/${TEPO_SPACE_ID}/experiments`,
      {
        method: 'POST',
        token: owner.jwt,
        body: {
          code: 'EXP-EDGE-QA',
          name: 'US & Edge-Case Verification Suite',
          domain: 'ai-ml',
          hypothesis:
            'Validates RBAC isolation, DDP/OOM/offline SDK recovery, HPO budget/ASHA, page sync drift, freeze guards, and Merkle audit integrity.',
        },
      },
    );
  }

  const masterToken = await apiOk<{ id: string; token: string }>(
    `/api/v1/spaces/${TEPO_SPACE_ID}/experiment-governance/tokens`,
    {
      method: 'POST',
      token: owner.jwt,
      body: { name: `uc-suite-worker-${Date.now().toString().slice(-4)}` },
    },
  );

  const sdkRes = await fetch(
    `${API_BASE}/api/v1/experiments/ingest/sdk/flux_exp.py`,
  );
  assertCond(sdkRes.ok, `GET flux_exp.py failed with ${sdkRes.status}`);
  const sdkSource = await sdkRes.text();

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-uc-'));
  fs.writeFileSync(path.join(tmpDir, 'flux_exp.py'), sdkSource, 'utf8');

  const ctx: SharedCtx = {
    ownerJwt: owner.jwt,
    ownerUserId: owner.userId,
    reviewerJwt: reviewer.jwt,
    spaceId: TEPO_SPACE_ID,
    edgeExpId: edgeGroup.id,
    sdkToken: masterToken.token,
    tmpDir,
    results: [],
  };

  try {
    await runUserStory1AccessAndTokens(ctx);
    const us2 = await runUserStory2SdkResilience(ctx);
    await runUserStory3HpoBudgetAndAsha(ctx);
    await runUserStory4CompareAndDrift(
      ctx,
      us2.specialCharRunId,
      us2.crashRunId,
    );
    await runUserStory5GovernanceAndAudit(ctx);

    console.log(
      `\n🎉 ALL ${ctx.results.length} LIVE USER STORY / EDGE-CASE SCENARIOS PASSED!`,
    );
  } finally {
    await rawRequest(
      `/api/v1/spaces/${TEPO_SPACE_ID}/experiment-governance/tokens/${masterToken.id}`,
      { method: 'DELETE', token: owner.jwt },
    );
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ Experiment Use-Case Verification Failed:', err);
  process.exit(1);
});
