import 'dotenv/config';
import { spawnSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  EXTERNAL_BENCHMARK_SUITES,
  type BenchmarkRunJob,
  type BenchmarkSuiteSpec,
} from './experiments-seed/external-benchmark-datasets';

const API_BASE = (process.env.FLUX_API_URL || 'http://127.0.0.1:18300').replace(
  /\/$/,
  '',
);
const DEMO_EMAIL = process.env.FLUX_SIM_EMAIL || 'ngotanthanh92.26@gmail.com';
const DEMO_PASSWORD = process.env.FLUX_SIM_PASSWORD || 'Password123!';
const PREFERRED_PROJECT_ID =
  process.env.FLUX_SIM_SPACE_ID || 'c3ab53e1-8bda-4e2a-86fc-10ed8c3f77cc';

interface ApiEnvelope<T> {
  readonly data?: T;
}

function unwrap<T>(raw: ApiEnvelope<T> | T): T {
  if (
    raw &&
    typeof raw === 'object' &&
    'data' in raw &&
    raw.data !== undefined
  ) {
    return raw.data;
  }
  return raw as T;
}

async function apiRequest<T>(
  route: string,
  opts: {
    method?: string;
    token?: string;
    body?: unknown;
  } = {},
): Promise<T> {
  const res = await fetch(`${API_BASE}${route}`, {
    method: opts.method ?? 'GET',
    headers: {
      ...(opts.body !== undefined
        ? { 'Content-Type': 'application/json' }
        : {}),
      ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
    },
    ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
  });
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(
      `${opts.method ?? 'GET'} ${route} -> ${res.status}: ${errText}`,
    );
  }
  const json = (await res.json()) as ApiEnvelope<T> | T;
  return unwrap(json);
}

function buildWorkerScript(
  suite: BenchmarkSuiteSpec,
  experimentId: string,
  sweepId: string | null,
  sdkToken: string,
  workDir: string,
): string {
  const jobsPayload = suite.runs.map((job: BenchmarkRunJob) => {
    let artifactPath: string | null = null;
    if (job.artifactCsv) {
      artifactPath = path.join(workDir, job.artifactCsv.filename);
      fs.writeFileSync(artifactPath, job.artifactCsv.content, 'utf8');
    }
    return { ...job, artifactPath };
  });

  const payloadPath = path.join(
    workDir,
    `${suite.groupCode.toLowerCase()}_jobs.json`,
  );
  fs.writeFileSync(
    payloadPath,
    JSON.stringify({
      apiBase: API_BASE,
      experimentId,
      sweepId,
      sdkToken,
      benchmarkName: suite.benchmarkName,
      jobs: jobsPayload,
    }),
    'utf8',
  );

  return `
import json, math
from pathlib import Path
import flux_exp

cfg = json.loads(Path(${JSON.stringify(payloadPath)}).read_text(encoding="utf-8"))
api_base = cfg["apiBase"]
token = cfg["sdkToken"]
exp_id = cfg["experimentId"]
benchmark_name = cfg["benchmarkName"]
created_runs = {}

for job in cfg["jobs"]:
    with flux_exp.init(
        experiment_id=exp_id,
        name=job["name"],
        token=token,
        base_url=api_base,
        benchmark_name=benchmark_name,
        hyperparameters=job["hyperparameters"],
        tags=job["tags"],
        auto_provenance=True,
        flush_interval=0.25,
    ) as run:
        curves = job["curves"]
        steps = curves["steps"]
        for s in range(1, steps + 1):
            frac = 1.0 - math.exp(-s / 9.0)
            pts = {}
            for key in curves["metricKeys"]:
                init_v = float(curves["initials"][key])
                tgt_v = float(curves["targets"][key])
                pts[key] = round(init_v + (tgt_v - init_v) * frac, 4)
            run.log(pts, step=s)
        for line in job["logs"]:
            run.log_text(line, level="info")
        if job.get("artifactPath"):
            run.log_artifact(job["artifactPath"], kind="dataset", role="output", version="1.0.0")
        if job.get("includeDiagnostics"):
            run.log_confusion_matrix(
                "gsm8k_error_taxonomy",
                labels=["arithmetic", "unit_conv", "multi_step", "correct"],
                matrix=[[3, 1, 2, 1], [0, 2, 1, 2], [2, 1, 4, 2], [1, 1, 1, 76]],
                step=steps,
            )
            run.log_curve(
                "calibration_reliability",
                points=[{"x": 0.25, "y": 0.28}, {"x": 0.55, "y": 0.54}, {"x": 0.85, "y": 0.84}],
                kind="calibration",
                step=steps,
            )
            run.log_eval_samples(
                "gsm8k_sample_predictions",
                rows=[
                    {"id": "gsm_01", "target": "42", "prediction": "42", "correct": True, "slice": "arithmetic"},
                    {"id": "gsm_02", "target": "128", "prediction": "128", "correct": True, "slice": "multi_step"},
                    {"id": "gsm_03", "target": "19", "prediction": "17", "correct": False, "slice": "unit_conv"},
                ],
                step=steps,
            )
        run.summary_metrics.update(job["summaryMetrics"])
        created_runs[job["name"]] = run.id

if cfg.get("sweepId"):
    for idx in range(${suite.sweep?.trialCount ?? 0}):
        with flux_exp.ask_sweep(
            cfg["sweepId"],
            token=token,
            base_url=api_base,
            tags=["sweep-trial", "${suite.platform.id}"],
            flush_interval=0.25,
        ) as trial:
            lr = float(trial.hyperparameters.get("lr", 0.0005))
            units = int(trial.hyperparameters.get("max_units", 256))
            lr_pen = min(0.28, abs(math.log10(max(lr, 1e-6)) - math.log10(0.0005)) * 0.14)
            unit_gain = (units - 64) / 448.0 * 0.06
            acc = round(max(0.54, min(0.925, 0.86 + unit_gain - lr_pen)), 4)
            for s in (4, 8, 16, 32):
                factor = 0.42 if idx == 3 else (0.65 + (s / 32.0) * 0.35)
                should_prune = trial.log({"val_balanced_acc": round(acc * factor, 4)}, step=s)
                if should_prune:
                    break
            trial.summary_metrics["val_balanced_acc"] = round(acc * (0.42 if idx == 3 else 1.0), 4)

print(json.dumps({"group": cfg["experimentId"], "runs": created_runs}))
`.trim();
}

async function main() {
  console.log(`🔌 Connecting to Flux API at ${API_BASE}...`);
  const loginRes = await apiRequest<{
    accessToken?: string;
    tokens?: { accessToken?: string };
  }>('/api/v1/auth/login', {
    method: 'POST',
    body: { email: DEMO_EMAIL, password: DEMO_PASSWORD },
  });
  const jwt = loginRes.accessToken || loginRes.tokens?.accessToken;
  if (!jwt) {
    throw new Error(
      'Failed to authenticate simulator user against /api/v1/auth/login',
    );
  }

  // 1. Resolve target Project spaceId (fallback to personal if Tepo is absent)
  let spaceId = 'personal';
  const projectsRaw = await apiRequest<
    | Array<{ id: string; identifier?: string; name?: string }>
    | {
        items?: Array<{ id: string; identifier?: string; name?: string }>;
        projects?: Array<{ id: string; identifier?: string; name?: string }>;
      }
  >('/api/v1/projects', { token: jwt });
  const projects = Array.isArray(projectsRaw)
    ? projectsRaw
    : (projectsRaw.items ?? projectsRaw.projects ?? []);
  const preferred =
    projects.find((p) => p.id === PREFERRED_PROJECT_ID) ||
    projects.find((p) => p.identifier === 'TEPO') ||
    projects[0];
  if (preferred) {
    spaceId = preferred.id;
  }
  console.log(
    `📁 Target space: ${preferred ? `${preferred.name} (${spaceId})` : 'Personal Space'}`,
  );

  // 2. Issue one fresh ingestion token for external simulator workers
  const issuedToken = await apiRequest<{ id: string; token: string }>(
    `/api/v1/spaces/${encodeURIComponent(spaceId)}/experiment-governance/tokens`,
    {
      method: 'POST',
      token: jwt,
      body: {
        name: `external-platforms-sim-${new Date().toISOString().slice(11, 19)}`,
      },
    },
  );
  console.log(
    `🔑 Issued ingestion token prefix ${issuedToken.token.slice(0, 14)}...`,
  );

  // 3. Download live flux_exp.py SDK directly from the backend ingestion endpoint
  const sdkRes = await fetch(
    `${API_BASE}/api/v1/experiments/ingest/sdk/flux_exp.py`,
  );
  if (!sdkRes.ok) {
    throw new Error(`Failed to fetch flux_exp.py SDK: ${sdkRes.status}`);
  }
  const sdkSource = await sdkRes.text();

  const existingGroups = await apiRequest<
    Array<{ id: string; code: string; name: string }>
  >(`/api/v1/spaces/${encodeURIComponent(spaceId)}/experiments`, {
    token: jwt,
  });

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flux-ext-sim-'));
  try {
    fs.writeFileSync(path.join(tmpDir, 'flux_exp.py'), sdkSource, 'utf8');

    for (const suite of EXTERNAL_BENCHMARK_SUITES) {
      let group = existingGroups.find(
        (g) => g.code === suite.groupCode || g.name === suite.groupName,
      );
      if (!group) {
        group = await apiRequest<{ id: string; code: string; name: string }>(
          `/api/v1/spaces/${encodeURIComponent(spaceId)}/experiments`,
          {
            method: 'POST',
            token: jwt,
            body: {
              code: suite.groupCode,
              name: suite.groupName,
              domain: suite.domain,
              hypothesis: suite.hypothesis,
            },
          },
        );
      }

      let sweepId: string | null = null;
      if (suite.sweep) {
        const searchSpaceObj: Record<
          string,
          { type: 'float' | 'int'; min: number; max: number; log?: boolean }
        > = {};
        for (const axis of suite.sweep.searchSpace) {
          searchSpaceObj[axis.key] =
            axis.type === 'float'
              ? {
                  type: 'float',
                  min: axis.min,
                  max: axis.max,
                  ...(axis.logScale ? { log: true } : {}),
                }
              : { type: 'int', min: axis.min, max: axis.max };
        }
        const createdSweep = await apiRequest<{ id: string }>(
          `/api/v1/spaces/${encodeURIComponent(spaceId)}/experiment-governance/sweeps`,
          {
            method: 'POST',
            token: jwt,
            body: {
              experimentId: group.id,
              name: suite.sweep.name,
              method: suite.sweep.method,
              objectiveKey: suite.sweep.objectiveKey,
              objectiveDirection: suite.sweep.objectiveDirection,
              maxTrials: suite.sweep.maxTrials,
              searchSpace: searchSpaceObj,
            },
          },
        );
        sweepId = createdSweep.id;
      }

      const workerFile = path.join(tmpDir, `worker_${suite.platform.id}.py`);
      const workerCode = buildWorkerScript(
        suite,
        group.id,
        sweepId,
        issuedToken.token,
        tmpDir,
      );
      fs.writeFileSync(workerFile, workerCode, 'utf8');

      console.log(
        `🚀 Launching external Python worker [${suite.platform.id}] -> ${suite.groupName}...`,
      );
      const proc = spawnSync('python', [workerFile], {
        cwd: tmpDir,
        encoding: 'utf8',
        env: {
          ...process.env,
          ...suite.platform.env,
          FLUX_DEVICE_OVERRIDE: suite.platform.deviceOverride,
        },
      });
      if (proc.status !== 0) {
        throw new Error(
          `Python worker ${suite.platform.id} exited with ${proc.status}:\n${proc.stderr}\n${proc.stdout}`,
        );
      }

      const parsed = JSON.parse(proc.stdout.trim()) as {
        runs: Record<string, string>;
      };
      for (const job of suite.runs) {
        const runId = parsed.runs[job.name];
        if (runId && (job.isBaseline || job.isSota)) {
          await apiRequest(
            `/api/v1/spaces/${encodeURIComponent(spaceId)}/experiment-runs/${runId}`,
            {
              method: 'PATCH',
              token: jwt,
              body: {
                ...(job.isBaseline ? { isBaseline: true } : {}),
                ...(job.isSota ? { isSota: true } : {}),
              },
            },
          );
        }
      }
      console.log(
        `✅ [${suite.platform.id}] streamed ${Object.keys(parsed.runs).length} runs${sweepId ? ` + ${suite.sweep?.trialCount ?? 0} sweep trials` : ''} into ${suite.groupName}`,
      );
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('❌ External experiments simulation failed:', err);
  process.exit(1);
});
