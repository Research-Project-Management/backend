// ============================================================================
// Pure Domain: Ecosystem SDK Integrations (Optuna, HuggingFace, PyTorch Lightning,
// Matplotlib) & TypeScript SDK with Multimodal Evaluation Helpers
// ============================================================================

export const PYTHON_ECOSYSTEM_INTEGRATIONS_SOURCE = `

class FluxOptunaCallback:
    """Drop-in Optuna callback: runs CMA-ES / QMC / Multivariate TPE locally in Optuna
    while syncing every completed/pruned trial directly to Flux."""

    def __init__(
        self,
        experiment_id: str,
        *,
        token: str | None = None,
        base_url: str | None = None,
        metric_name: str = "objective",
        tags: list[str] | None = None,
    ) -> None:
        self.experiment_id = experiment_id
        self.token = token
        self.base_url = base_url
        self.metric_name = metric_name
        self.tags = tags or ["optuna"]

    def __call__(self, study: Any, trial: Any) -> None:
        state_name = getattr(trial.state, "name", str(trial.state)).upper()
        status = "completed" if "COMPLETE" in state_name else ("cancelled" if "PRUNED" in state_name else "failed")
        params = {k: v for k, v in (trial.params or {}).items() if isinstance(v, (str, int, float, bool)) or v is None}
        summary: dict[str, float] = {}
        if getattr(trial, "values", None) and len(trial.values) > 1:
            for idx, val in enumerate(trial.values):
                if isinstance(val, (int, float)):
                    summary[f"{self.metric_name}_{idx}"] = float(val)
        elif getattr(trial, "value", None) is not None:
            summary[self.metric_name] = float(trial.value)

        run = init(
            experiment_id=self.experiment_id,
            name=f"optuna-trial-{trial.number}",
            hyperparameters=params,
            tags=self.tags,
            token=self.token,
            base_url=self.base_url,
            auto_provenance=False,
        )
        run.finish(status=status, summary_metrics=summary)


class FluxHFTrainerCallback:
    """Drop-in HuggingFace transformers.TrainerCallback adapter."""

    def __init__(self, run: FluxRun) -> None:
        self.run = run

    def on_log(self, args: Any, state: Any, control: Any, logs: dict[str, Any] | None = None, **kwargs: Any) -> None:
        if not logs:
            return
        numeric = {k: float(v) for k, v in logs.items() if isinstance(v, (int, float))}
        if numeric:
            step = int(getattr(state, "global_step", 0))
            self.run.log(numeric, step=step)

    def on_train_end(self, args: Any, state: Any, control: Any, **kwargs: Any) -> None:
        self.run.flush()


class FluxLightningLogger:
    """Drop-in PyTorch Lightning Logger adapter with DDP Rank-0 safety."""

    def __init__(self, run: FluxRun) -> None:
        self.run = run

    @property
    def name(self) -> str:
        return self.run.name

    @property
    def version(self) -> str:
        return self.run.id

    def log_hyperparams(self, params: dict[str, Any] | Any) -> None:
        raw = vars(params) if not isinstance(params, dict) and hasattr(params, "__dict__") else dict(params or {})
        clean = {str(k): v for k, v in raw.items() if isinstance(v, (str, int, float, bool)) or v is None}
        if clean and not getattr(self.run, "is_noop", False):
            self.run.transport.request_json("POST", f"/runs/{self.run.id}/batch", {"hyperparameters": clean})

    def log_metrics(self, metrics: dict[str, float], step: int | None = None) -> None:
        numeric = {str(k): float(v) for k, v in metrics.items() if isinstance(v, (int, float))}
        if numeric:
            self.run.log(numeric, step=int(step or 0))

    def save(self) -> None:
        self.run.flush()

    def finalize(self, status: str) -> None:
        mapped = "completed" if status == "success" else ("failed" if status == "failed" else "completed")
        self.run.finish(status=mapped)


def log_matplotlib_figure(
    run: FluxRun,
    figure: Any,
    name: str = "figure",
    version: str = "v1",
    fmt: str = "svg",
) -> dict[str, Any]:
    """Exports a Matplotlib figure as crisp vector SVG/PDF and deduplicates via Flux CAS."""
    import tempfile

    ext = "pdf" if fmt.lower() == "pdf" else "svg"
    safe_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", name).strip("._") or "figure"
    with tempfile.TemporaryDirectory() as tmp:
        out_path = Path(tmp) / f"{safe_name}.{ext}"
        figure.savefig(out_path, format=ext, bbox_inches="tight")
        return run.log_artifact(out_path, name=name, kind="output", version=version)
`;

export function buildTypeScriptFluxSdkSource(
  defaultApiBaseUrl: string,
): string {
  return `// Flux Experiments Zero-Dependency Resilient TypeScript SDK (flux-exp-sdk-typescript.ts)
// Supports Node.js 20+, Bun, Deno & Edge runtimes with retry queue, pre-flight CAS SHA-256,
// Multimodal Evaluation Diagnostics, & Ask-and-Tell HPO.

export interface FluxClientOptions {
  token: string;
  baseUrl?: string;
  maxRetries?: number;
}

export interface MetricPoint {
  key: string;
  step: number;
  value: number;
}

export interface EvaluationEntry {
  kind:
    | 'confusion_matrix'
    | 'pr_curve'
    | 'roc_curve'
    | 'calibration'
    | 'histogram'
    | 'media_step'
    | 'eval_samples';
  key: string;
  step?: number;
  payload: Record<string, unknown>;
}

export interface ArtifactUploadOptions {
  filename: string;
  data: ArrayBuffer | Uint8Array;
  mimeType?: string;
  kind: string;
  name?: string;
  version?: string;
  format?: string;
  stage?: string;
  description?: string;
  runId?: string;
  role?: string;
}

export class FluxExperimentClient {
  private readonly ingestUrl: string;
  private readonly token: string;
  private readonly maxRetries: number;

  constructor(opts: FluxClientOptions) {
    const base = (opts.baseUrl ?? '${defaultApiBaseUrl}').replace(/\\/$/, '');
    this.ingestUrl = \`\${base}/api/v1/experiments/ingest\`;
    this.token = opts.token;
    this.maxRetries = opts.maxRetries ?? 4;
  }

  private async request<T>(
    method: string,
    path: string,
    body?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        const res = await fetch(\`\${this.ingestUrl}\${path}\`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'x-experiment-token': this.token,
            ...extraHeaders,
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
        });
        const raw = await res.text();
        if (!res.ok) {
          if (res.status < 500 && res.status !== 429) {
            throw new Error(\`Flux HTTP \${res.status}: \${raw || res.statusText}\`);
          }
          throw new Error(\`Flux HTTP \${res.status}\`);
        }
        const json = (raw ? JSON.parse(raw) : {}) as { data?: T } & T;
        return (json.data !== undefined ? json.data : json) as T;
      } catch (err) {
        attempt += 1;
        if (attempt > this.maxRetries) throw err;
        await new Promise((r) => setTimeout(r, Math.min(8000, 200 * 2 ** (attempt - 1))));
      }
    }
  }

  private async putBytes(url: string, data: Uint8Array, mimeType: string): Promise<string> {
    let attempt = 0;
    const target = url.startsWith('http') ? url : \`\${this.ingestUrl}\${url}\`;
    while (true) {
      try {
        const res = await fetch(target, {
          method: 'PUT',
          headers: {
            'Content-Type': mimeType,
            'Content-Length': String(data.byteLength),
          },
          body: data,
        });
        if (!res.ok) {
          if (res.status < 500 && res.status !== 429) {
            throw new Error(\`Flux upload HTTP \${res.status}\`);
          }
          throw new Error(\`Flux upload HTTP \${res.status}\`);
        }
        return (res.headers.get('ETag') ?? '').replace(/^"|"$/g, '');
      } catch (err) {
        attempt += 1;
        if (attempt > this.maxRetries) throw err;
        await new Promise((r) => setTimeout(r, Math.min(8000, 200 * 2 ** (attempt - 1))));
      }
    }
  }

  startRun(payload: {
    experimentId: string;
    name: string;
    device?: string;
    gitBranch?: string;
    gitCommit?: string;
    distributedGroup?: string;
    worldSize?: number;
    nodeRank?: number;
    benchmarkName?: string;
    hyperparameters?: Record<string, string | number | boolean | null>;
    tags?: string[];
  }) {
    return this.request<{ id: string; name: string }>('POST', '/runs', payload);
  }

  askSweepTrial(sweepId: string, payload: { device?: string; tags?: string[] } = {}) {
    return this.request<{
      trialNumber: number;
      runId: string;
      hyperparameters: Record<string, string | number | boolean | null>;
    }>('POST', \`/sweeps/\${sweepId}/ask\`, payload);
  }

  logBatch(
    runId: string,
    payload: {
      metrics?: MetricPoint[];
      logs?: Array<{ level?: string; message: string }>;
      evaluations?: EvaluationEntry[];
      summaryMetrics?: Record<string, number>;
    },
  ) {
    const idempotencyKey = \`flux-sdk-\${runId}-\${crypto.randomUUID()}\`;
    return this.request<{ metricsLogged: number; shouldPrune?: boolean }>(
      'POST',
      \`/runs/\${runId}/batch\`,
      payload,
      { 'Idempotency-Key': idempotencyKey },
    );
  }

  logEvaluations(runId: string, entries: EvaluationEntry[]) {
    return this.request<{ count: number }>(
      'POST',
      \`/runs/\${runId}/evaluations\`,
      { entries },
    );
  }

  async uploadArtifact(options: ArtifactUploadOptions) {
    const bytes = options.data instanceof Uint8Array
      ? options.data
      : new Uint8Array(options.data);
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    const sha256 = Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
    const metadata = {
      filename: options.filename,
      mimeType: options.mimeType ?? 'application/octet-stream',
      sizeBytes: bytes.byteLength,
      sha256,
      kind: options.kind,
      ...(options.name ? { name: options.name } : {}),
      ...(options.version ? { version: options.version } : {}),
      ...(options.format ? { format: options.format } : {}),
      ...(options.stage ? { stage: options.stage } : {}),
      ...(options.description ? { description: options.description } : {}),
      ...(options.runId ? { runId: options.runId } : {}),
      ...(options.role ? { role: options.role } : {}),
    };
    const presign = await this.request<{
      deduplicated: boolean;
      mode: 'instant_cas' | 'single' | 'multipart';
      uploadUrl?: string | null;
      storageKey?: string;
      sessionId?: string;
      partSize?: number;
      parts?: Array<{ partNumber: number; uploadUrl: string }>;
    }>('POST', '/artifacts/presign', metadata);
    if (presign.deduplicated || presign.mode === 'instant_cas') return presign;

    if (presign.mode === 'single') {
      if (!presign.uploadUrl || !presign.storageKey) {
        throw new Error('Flux did not return a single-part upload target');
      }
      await this.putBytes(presign.uploadUrl, bytes, metadata.mimeType);
      return this.request('POST', '/artifacts/complete', {
        ...metadata,
        mode: 'single',
        storageKey: presign.storageKey,
      });
    }

    if (!presign.sessionId || !presign.partSize || !presign.parts?.length) {
      throw new Error('Flux did not return multipart upload details');
    }
    const parts = await Promise.all(presign.parts.map(async (part) => {
      const start = (part.partNumber - 1) * presign.partSize!;
      const etag = await this.putBytes(
        part.uploadUrl,
        bytes.slice(start, start + presign.partSize!),
        metadata.mimeType,
      );
      return { partNumber: part.partNumber, etag };
    }));
    return this.request('POST', '/artifacts/complete', {
      ...metadata,
      mode: 'multipart',
      sessionId: presign.sessionId,
      parts,
    });
  }

  heartbeat(runId: string) {
    return this.request<{ alive: boolean }>('POST', \`/runs/\${runId}/heartbeat\`, {});
  }

  finishRun(
    runId: string,
    payload: {
      status: 'completed' | 'failed' | 'cancelled';
      summaryMetrics?: Record<string, number>;
      exitReason?: string;
    },
  ) {
    return this.request('PATCH', \`/runs/\${runId}/finish\`, payload);
  }
}
`;
}
