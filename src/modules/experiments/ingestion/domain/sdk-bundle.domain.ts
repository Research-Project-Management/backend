// ============================================================================
// Pure Domain: Zero-Dependency Offline-Resilient Client SDK Bundles (DDP Safe)
// Served at GET /api/v1/experiments/ingest/sdk/flux-exp-sdk-python.py & flux-exp-sdk-typescript.ts
// ============================================================================

import {
  buildTypeScriptFluxSdkSource,
  PYTHON_ECOSYSTEM_INTEGRATIONS_SOURCE,
} from './sdk-integrations.domain';
import { PYTHON_SPOOL_AND_TRANSPORT_SOURCE } from './sdk-python-core.domain';

export { buildTypeScriptFluxSdkSource };

export function buildPythonFluxSdkSource(defaultApiBaseUrl: string): string {
  return `"""Flux Experiments Zero-Dependency Resilient Python SDK (flux_exp.py).

Features:
- Multi-GPU DDP Rank-0 guard & cross-process atomic file-locked JSONL offline spool
- Automatic git commit, branch, uncommitted git diff, pip freeze & GPU hardware provenance
- Background heartbeat & exception hook so crashed runs never hang in 'running'
- 3-worker parallel S3 multipart upload with per-part exponential backoff & SHA-256 CAS dedup
- Multimodal diagnostics logging (confusion matrices, PR/ROC curves, histograms, eval samples)
- Language-agnostic Ask-and-Tell HPO (Constant-Liar TPE/MOTPE sampler + ASHA pruner)
"""

from __future__ import annotations

import atexit
import concurrent.futures
import hashlib
import json
import math
import os
import platform
import random
import re
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator

DEFAULT_FLUX_URL = os.environ.get("FLUX_API_URL", "${defaultApiBaseUrl}")
CHUNK_SIZE = 8 * 1024 * 1024
${PYTHON_SPOOL_AND_TRANSPORT_SOURCE}

class FluxRun:
    is_noop: bool = False

    def __init__(
        self,
        transport: FluxHttpTransport,
        run_data: dict[str, Any],
        spool_dir: Path,
        flush_interval: float = 1.5,
        heartbeat_interval: float = 30.0,
    ) -> None:
        self.transport = transport
        self.id = str(run_data["id"])
        self.name = str(run_data.get("name") or self.id)
        self.hyperparameters: dict[str, Any] = dict(run_data.get("hyperparameters") or {})
        self.should_prune: bool = False
        self.summary_metrics: dict[str, float] = {}
        self._spool = JsonlOfflineSpool(spool_dir / f"{self.id}.jsonl")
        self._flush_lock = threading.Lock()
        self._stop_event = threading.Event()
        self._finished = False
        self._flush_interval = flush_interval
        self._heartbeat_interval = heartbeat_interval
        self._worker = threading.Thread(target=self._background_loop, daemon=True)
        self._worker.start()
        atexit.register(self._atexit_cleanup)

    def log(self, metrics: dict[str, float], step: int) -> bool:
        pts = []
        for k, v in metrics.items():
            fv = float(v)
            if not math.isfinite(fv):
                continue
            pts.append({"key": str(k), "step": int(step), "value": fv})
            self.summary_metrics[str(k)] = fv
        if pts:
            self._spool.append({"runId": self.id, "kind": "metrics", "items": pts})
        return self.should_prune

    def log_text(self, message: str, level: str = "info") -> None:
        self._spool.append(
            {"runId": self.id, "kind": "logs", "items": [{"level": level, "message": str(message)}]}
        )

    def log_confusion_matrix(
        self, key: str, labels: list[str], matrix: list[list[float]], step: int = 0
    ) -> None:
        self._spool.append(
            {
                "runId": self.id,
                "kind": "evaluations",
                "items": [
                    {
                        "kind": "confusion_matrix",
                        "key": key,
                        "step": int(step),
                        "payload": {"labels": labels, "matrix": matrix},
                    }
                ],
            }
        )

    def log_curve(
        self, key: str, points: list[dict[str, float]], kind: str = "pr_curve", step: int = 0
    ) -> None:
        self._spool.append(
            {
                "runId": self.id,
                "kind": "evaluations",
                "items": [{"kind": kind, "key": key, "step": int(step), "payload": {"points": points}}],
            }
        )

    def log_histogram(
        self,
        key: str,
        bin_edges: list[float],
        counts: list[int],
        step: int = 0,
        mean: float | None = None,
        std: float | None = None,
    ) -> None:
        payload: dict[str, Any] = {"binEdges": bin_edges, "counts": counts}
        if mean is not None:
            payload["mean"] = float(mean)
        if std is not None:
            payload["std"] = float(std)
        self._spool.append(
            {
                "runId": self.id,
                "kind": "evaluations",
                "items": [{"kind": "histogram", "key": key, "step": int(step), "payload": payload}],
            }
        )

    def log_eval_samples(
        self, key: str, rows: list[dict[str, Any]], step: int = 0, slice_name: str | None = None
    ) -> None:
        self._spool.append(
            {
                "runId": self.id,
                "kind": "evaluations",
                "items": [
                    {
                        "kind": "eval_samples",
                        "key": key,
                        "step": int(step),
                        "payload": {"slice": slice_name, "rows": rows},
                    }
                ],
            }
        )

    def flush(self, max_retries: int = 4) -> dict[str, Any] | None:
        with self._flush_lock:
            last_resp: dict[str, Any] | None = None
            while True:
                records, line_count = self._spool.read_pending(max_records=250)
                if line_count == 0:
                    break
                metrics: list[dict[str, Any]] = []
                logs: list[dict[str, Any]] = []
                evaluations: list[dict[str, Any]] = []
                for rec in records:
                    if rec.get("kind") == "metrics":
                        metrics.extend(rec.get("items") or [])
                    elif rec.get("kind") == "logs":
                        logs.extend(rec.get("items") or [])
                    elif rec.get("kind") == "evaluations":
                        evaluations.extend(rec.get("items") or [])

                batch_key = "flux-sdk-" + hashlib.sha256(
                    json.dumps(records, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest()

                attempt = 0
                sent = False
                while attempt <= max_retries:
                    try:
                        last_resp = self.transport.request_json(
                            "POST",
                            f"/runs/{self.id}/batch",
                            {"metrics": metrics, "logs": logs, "evaluations": evaluations},
                            {"Idempotency-Key": f"{self.id}:{batch_key}"},
                        )
                        if last_resp.get("shouldPrune") is True:
                            self.should_prune = True
                        self._spool.ack(line_count)
                        sent = True
                        break
                    except urllib.error.HTTPError as http_err:
                        if 400 <= http_err.code < 500 and http_err.code != 429:
                            print(
                                f"[flux_exp] Dropping unrecoverable batch (HTTP {http_err.code})",
                                file=sys.stderr,
                            )
                            self._spool.ack(line_count)
                            sent = True
                            break
                        attempt += 1
                        if attempt > max_retries:
                            return last_resp
                        sleep_s = min(8.0, 0.2 * (2 ** (attempt - 1))) + random.uniform(0, 0.05)
                        time.sleep(sleep_s)
                    except (urllib.error.URLError, TimeoutError, OSError):
                        attempt += 1
                        if attempt > max_retries:
                            return last_resp
                        sleep_s = min(8.0, 0.2 * (2 ** (attempt - 1))) + random.uniform(0, 0.05)
                        time.sleep(sleep_s)
                if not sent:
                    break
            return last_resp

    def log_artifact(
        self,
        file_path: str | os.PathLike[str],
        *,
        kind: str = "checkpoint",
        name: str | None = None,
        version: str = "v1",
        role: str = "output",
        mime_type: str = "application/octet-stream",
        concurrency: int = 3,
    ) -> dict[str, Any]:
        p = Path(file_path)
        size_bytes = p.stat().st_size
        sha256 = compute_file_sha256(p)
        base_meta = {
            "filename": p.name,
            "mimeType": mime_type,
            "sizeBytes": size_bytes,
            "sha256": sha256,
            "kind": kind,
            "name": name or p.stem,
            "version": version,
            "runId": self.id,
            "role": role,
        }
        presign = self.transport.request_json("POST", "/artifacts/presign", base_meta)
        if presign.get("deduplicated") and presign.get("mode") == "instant_cas":
            return presign

        mode = presign.get("mode")
        if mode == "single" and presign.get("uploadUrl"):
            self.transport.put_raw_bytes_with_retry(presign["uploadUrl"], p.read_bytes(), mime_type)
            return self.transport.request_json(
                "POST",
                "/artifacts/complete",
                {"mode": "single", "storageKey": presign["storageKey"], **base_meta},
            )

        if mode == "multipart":
            part_size = int(presign["partSize"])
            parts_spec = list(presign.get("parts") or [])

            def _upload_one(part_info: dict[str, Any]) -> dict[str, Any]:
                p_num = int(part_info["partNumber"])
                with p.open("rb") as fh:
                    fh.seek((p_num - 1) * part_size)
                    chunk = fh.read(part_size)
                etag = self.transport.put_raw_bytes_with_retry(
                    part_info["uploadUrl"], chunk, mime_type
                )
                return {"partNumber": p_num, "etag": etag}

            with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, concurrency)) as pool:
                completed_parts = sorted(
                    pool.map(_upload_one, parts_spec), key=lambda item: item["partNumber"]
                )
            return self.transport.request_json(
                "POST",
                "/artifacts/complete",
                {
                    "mode": "multipart",
                    "sessionId": presign["sessionId"],
                    "parts": completed_parts,
                    **base_meta,
                },
            )
        return presign

    def finish(
        self,
        status: str = "completed",
        summary_metrics: dict[str, float] | None = None,
        exit_reason: str | None = None,
    ) -> dict[str, Any]:
        if self._finished:
            return {}
        self._stop_event.set()
        if self._worker.is_alive() and threading.current_thread() is not self._worker:
            self._worker.join(timeout=5.0)
        self.flush(max_retries=3)
        merged_summary = {
            k: v
            for k, v in {**self.summary_metrics, **(summary_metrics or {})}.items()
            if isinstance(v, (int, float)) and math.isfinite(float(v))
        }
        payload: dict[str, Any] = {"status": status, "summaryMetrics": merged_summary}
        if exit_reason:
            payload["exitReason"] = exit_reason
        self._finished = True
        try:
            return self.transport.request_json("PATCH", f"/runs/{self.id}/finish", payload)
        except Exception:
            return {}

    def _background_loop(self) -> None:
        last_hb = time.monotonic()
        while not self._stop_event.wait(self._flush_interval):
            self.flush(max_retries=1)
            now = time.monotonic()
            if now - last_hb >= self._heartbeat_interval:
                last_hb = now
                try:
                    self.transport.request_json("POST", f"/runs/{self.id}/heartbeat", {})
                except Exception:
                    pass

    def _atexit_cleanup(self) -> None:
        if not self._finished:
            self.finish(status="completed")

    def __enter__(self) -> FluxRun:
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> bool:
        if exc_type is not None:
            tb_text = "".join(traceback.format_exception(exc_type, exc_val, exc_tb))
            self.log_text(tb_text, level="error")
            self.finish(status="failed", exit_reason=exc_type.__name__[:64])
            return False
        self.finish(
            status="cancelled" if self.should_prune else "completed",
            exit_reason="pruned_asha" if self.should_prune else None,
        )
        return False


class NoOpWorkerFluxRun:
    """Safe no-op proxy returned on non-zero DDP ranks when rank_zero_only=True."""

    is_noop: bool = True

    def __init__(self, name: str = "ddp-worker") -> None:
        self.id = "ddp-worker-noop"
        self.name = name
        self.hyperparameters: dict[str, Any] = {}
        self.should_prune = False
        self.summary_metrics: dict[str, float] = {}

    def log(self, metrics: dict[str, float], step: int) -> bool:
        return False

    def log_text(self, message: str, level: str = "info") -> None:
        return None

    def log_confusion_matrix(self, *args: Any, **kwargs: Any) -> None:
        return None

    def log_curve(self, *args: Any, **kwargs: Any) -> None:
        return None

    def log_histogram(self, *args: Any, **kwargs: Any) -> None:
        return None

    def log_eval_samples(self, *args: Any, **kwargs: Any) -> None:
        return None

    def flush(self, max_retries: int = 4) -> None:
        return None

    def log_artifact(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"skipped": True, "reason": "non_zero_ddp_rank"}

    def finish(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
        return {}

    def __enter__(self) -> NoOpWorkerFluxRun:
        return self

    def __exit__(self, *args: Any) -> bool:
        return False


def init(
    experiment_id: str,
    name: str,
    *,
    token: str | None = None,
    base_url: str | None = None,
    hyperparameters: dict[str, Any] | None = None,
    tags: list[str] | None = None,
    benchmark_name: str | None = None,
    distributed_group: str | None = None,
    rank_zero_only: bool = True,
    spool_dir: str | os.PathLike[str] = ".flux_spool",
    auto_provenance: bool = True,
    flush_interval: float = 1.5,
) -> FluxRun | NoOpWorkerFluxRun:
    rank, world, auto_group = _detect_ddp_env()
    if rank > 0 and rank_zero_only:
        return NoOpWorkerFluxRun(name=f"{name}-rank-{rank}")

    resolved_token = token or os.environ["FLUX_EXPERIMENT_TOKEN"]
    transport = FluxHttpTransport(base_url or DEFAULT_FLUX_URL, resolved_token)
    prov = capture_provenance() if auto_provenance else {}
    ddp_group = distributed_group or auto_group
    payload: dict[str, Any] = {
        "experimentId": experiment_id,
        "name": name if rank == 0 else f"{name} [rank {rank}]",
        "hyperparameters": hyperparameters or {},
        "tags": tags or [],
        **({"distributedGroup": ddp_group} if ddp_group else {}),
        **({"worldSize": world} if world > 1 else {}),
        **({"nodeRank": rank} if world > 1 else {}),
        **({"benchmarkName": benchmark_name} if benchmark_name else {}),
        **{k: v for k, v in prov.items() if v is not None},
    }
    created = transport.request_json("POST", "/runs", payload)
    return FluxRun(transport, created, Path(spool_dir), flush_interval=flush_interval)


def ask_sweep(
    sweep_id: str,
    *,
    token: str | None = None,
    base_url: str | None = None,
    tags: list[str] | None = None,
    rank_zero_only: bool = True,
    spool_dir: str | os.PathLike[str] = ".flux_spool",
    flush_interval: float = 1.5,
) -> FluxRun | NoOpWorkerFluxRun:
    rank, _world, _auto_group = _detect_ddp_env()
    if rank > 0 and rank_zero_only:
        return NoOpWorkerFluxRun(name=f"sweep-trial-rank-{rank}")
    resolved_token = token or os.environ["FLUX_EXPERIMENT_TOKEN"]
    transport = FluxHttpTransport(base_url or DEFAULT_FLUX_URL, resolved_token)
    prov = capture_provenance(capture_diff=False, capture_env=False)
    asked = transport.request_json(
        "POST",
        f"/sweeps/{sweep_id}/ask",
        {
            "device": prov.get("device"),
            "gitBranch": prov.get("gitBranch"),
            "gitCommit": prov.get("gitCommit"),
            "tags": tags or [],
        },
    )
    run_data = {
        "id": asked["runId"],
        "name": asked.get("runName") or asked["runId"],
        "hyperparameters": asked.get("hyperparameters") or {},
    }
    if prov.get("systemMetadata"):
        transport.request_json(
            "POST",
            f"/runs/{run_data['id']}/batch",
            {"systemMetadata": prov["systemMetadata"]},
        )
    return FluxRun(transport, run_data, Path(spool_dir), flush_interval=flush_interval)
${PYTHON_ECOSYSTEM_INTEGRATIONS_SOURCE}`;
}
