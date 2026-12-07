// ============================================================================
// Pure Domain: Zero-Dependency Offline-Resilient Client SDK Bundles
// Served at GET /api/v1/experiments/ingest/sdk/flux_exp.py & flux_exp.ts
// ============================================================================

import {
  buildTypeScriptFluxSdkSource,
  PYTHON_ECOSYSTEM_INTEGRATIONS_SOURCE,
} from './sdk-integrations.domain';

export { buildTypeScriptFluxSdkSource };

export function buildPythonFluxSdkSource(
  defaultApiBaseUrl = 'http://localhost:3001',
): string {
  return `"""Flux Experiments Zero-Dependency Resilient Python SDK (flux_exp.py).

Features:
- Offline-first JSONL write-ahead spool (.flux_spool/<run_id>.jsonl) with exponential backoff
- Automatic git commit, branch, uncommitted git diff, pip freeze & GPU hardware provenance
- Background heartbeat & exception hook so crashed runs never hang in 'running'
- Streaming 8MB-chunked SHA-256 pre-flight CAS deduplication & S3 multipart upload
- Language-agnostic Ask-and-Tell HPO (TPE sampler + ASHA early-stopping pruner)
"""

from __future__ import annotations

import atexit
import hashlib
import json
import os
import platform
import random
import subprocess
import sys
import threading
import time
import traceback
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_FLUX_URL = os.environ.get("FLUX_API_URL", "${defaultApiBaseUrl}")
CHUNK_SIZE = 8 * 1024 * 1024


def _run_cmd(cmd: list[str], timeout: float = 3.0) -> str | None:
    try:
        out = subprocess.check_output(cmd, stderr=subprocess.DEVNULL, timeout=timeout)
        return out.decode("utf-8", errors="replace").strip()
    except Exception:
        return None


def capture_provenance(capture_diff: bool = True, capture_env: bool = True) -> dict[str, Any]:
    git_commit = _run_cmd(["git", "rev-parse", "HEAD"])
    git_branch = _run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"])
    git_diff = _run_cmd(["git", "diff", "HEAD"], timeout=4.0) if capture_diff else None
    if git_diff and len(git_diff) > 262_144:
        git_diff = git_diff[:262_144] + "\\n... [truncated]"
    env_lock = (
        _run_cmd([sys.executable, "-m", "pip", "freeze"], timeout=6.0) if capture_env else None
    )
    if env_lock and len(env_lock) > 262_144:
        env_lock = env_lock[:262_144]

    gpu_info = _run_cmd(
        ["nvidia-smi", "--query-gpu=name,memory.total", "--format=csv,noheader"], timeout=2.5
    )
    device = gpu_info.splitlines()[0].strip() if gpu_info else platform.processor() or platform.machine()
    return {
        "device": device[:128] if device else None,
        "gitBranch": git_branch[:128] if git_branch else None,
        "gitCommit": git_commit[:64] if git_commit else None,
        "gitDiffPatch": git_diff or None,
        "envLockText": env_lock or None,
        "cliCommand": " ".join(sys.argv),
        "systemMetadata": {
            "python": platform.python_version(),
            "platform": platform.platform(),
            "cpuCount": os.cpu_count() or 1,
            "gpuRaw": gpu_info,
        },
    }


def compute_file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        while True:
            block = fh.read(CHUNK_SIZE)
            if not block:
                break
            digest.update(block)
    return digest.hexdigest()


class JsonlOfflineSpool:
    """Crash-safe local JSONL write-ahead log for metrics and console logs."""

    def __init__(self, spool_path: Path) -> None:
        self.path = spool_path
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def append(self, record: dict[str, Any]) -> None:
        line = json.dumps(record, separators=(",", ":")) + "\\n"
        with self._lock:
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(line)

    def read_pending(self, max_records: int = 250) -> tuple[list[dict[str, Any]], int]:
        with self._lock:
            if not self.path.exists():
                return [], 0
            lines = self.path.read_text(encoding="utf-8").splitlines()
        batch_lines = lines[:max_records]
        parsed: list[dict[str, Any]] = []
        for raw in batch_lines:
            if not raw.strip():
                continue
            try:
                parsed.append(json.loads(raw))
            except json.JSONDecodeError:
                continue
        return parsed, len(batch_lines)

    def ack(self, consumed_lines: int) -> None:
        if consumed_lines <= 0:
            return
        with self._lock:
            if not self.path.exists():
                return
            lines = self.path.read_text(encoding="utf-8").splitlines()
            remaining = lines[consumed_lines:]
            if not remaining:
                self.path.unlink(missing_ok=True)
            else:
                self.path.write_text("\\n".join(remaining) + "\\n", encoding="utf-8")


class FluxHttpTransport:
    def __init__(self, base_url: str, token: str, timeout: float = 15.0) -> None:
        self.ingest_url = base_url.rstrip("/") + "/api/v1/experiments/ingest"
        self.token = token
        self.timeout = timeout

    def request_json(
        self, method: str, path: str, payload: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        url = f"{self.ingest_url}{path}"
        body = json.dumps(payload).encode("utf-8") if payload is not None else b"{}"
        req = urllib.request.Request(
            url,
            data=body if method != "GET" else None,
            method=method,
            headers={
                "Content-Type": "application/json",
                "x-experiment-token": self.token,
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("data"), dict):
            return raw["data"]
        return raw if isinstance(raw, dict) else {}

    def put_raw_bytes(self, url: str, data: bytes, mime_type: str) -> str:
        req = urllib.request.Request(
            url,
            data=data,
            method="PUT",
            headers={"Content-Type": mime_type, "Content-Length": str(len(data))},
        )
        with urllib.request.urlopen(req, timeout=max(60.0, self.timeout)) as resp:
            return (resp.headers.get("ETag") or "").strip('"')


class FluxRun:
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
            pts.append({"key": str(k), "step": int(step), "value": fv})
            self.summary_metrics[str(k)] = fv
        if pts:
            self._spool.append({"kind": "metrics", "items": pts})
        return self.should_prune

    def log_text(self, message: str, level: str = "info") -> None:
        self._spool.append({"kind": "logs", "items": [{"level": level, "message": str(message)}]})

    def flush(self, max_retries: int = 4) -> dict[str, Any] | None:
        last_resp: dict[str, Any] | None = None
        while True:
            records, line_count = self._spool.read_pending(max_records=250)
            if line_count == 0:
                break
            metrics: list[dict[str, Any]] = []
            logs: list[dict[str, Any]] = []
            for rec in records:
                if rec.get("kind") == "metrics":
                    metrics.extend(rec.get("items") or [])
                elif rec.get("kind") == "logs":
                    logs.extend(rec.get("items") or [])

            attempt = 0
            sent = False
            while attempt <= max_retries:
                try:
                    last_resp = self.transport.request_json(
                        "POST",
                        f"/runs/{self.id}/batch",
                        {"metrics": metrics, "logs": logs},
                    )
                    if last_resp.get("shouldPrune") is True:
                        self.should_prune = True
                    self._spool.ack(line_count)
                    sent = True
                    break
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
    ) -> dict[str, Any]:
        p = Path(file_path)
        size_bytes = p.stat().st_size
        sha256 = compute_file_sha256(p)
        presign = self.transport.request_json(
            "POST",
            "/artifacts/presign",
            {
                "filename": p.name,
                "mimeType": mime_type,
                "sizeBytes": size_bytes,
                "sha256": sha256,
                "kind": kind,
                "name": name or p.stem,
                "version": version,
                "runId": self.id,
                "role": role,
            },
        )
        if presign.get("deduplicated") and presign.get("mode") == "instant_cas":
            return presign

        mode = presign.get("mode")
        if mode == "single" and presign.get("uploadUrl"):
            self.transport.put_raw_bytes(presign["uploadUrl"], p.read_bytes(), mime_type)
            return self.transport.request_json(
                "POST",
                "/artifacts/complete",
                {
                    "mode": "single",
                    "storageKey": presign["storageKey"],
                    "filename": p.name,
                    "mimeType": mime_type,
                    "sizeBytes": size_bytes,
                    "sha256": sha256,
                    "kind": kind,
                    "name": name or p.stem,
                    "version": version,
                    "runId": self.id,
                    "role": role,
                },
            )

        if mode == "multipart":
            part_size = int(presign["partSize"])
            completed_parts: list[dict[str, Any]] = []
            with p.open("rb") as fh:
                for part_info in presign.get("parts") or []:
                    p_num = int(part_info["partNumber"])
                    fh.seek((p_num - 1) * part_size)
                    chunk = fh.read(part_size)
                    etag = self.transport.put_raw_bytes(part_info["uploadUrl"], chunk, mime_type)
                    completed_parts.append({"partNumber": p_num, "etag": etag})
            return self.transport.request_json(
                "POST",
                "/artifacts/complete",
                {
                    "mode": "multipart",
                    "sessionId": presign["sessionId"],
                    "parts": completed_parts,
                    "filename": p.name,
                    "mimeType": mime_type,
                    "sizeBytes": size_bytes,
                    "sha256": sha256,
                    "kind": kind,
                    "name": name or p.stem,
                    "version": version,
                    "runId": self.id,
                    "role": role,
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
        self.flush(max_retries=3)
        merged_summary = {**self.summary_metrics, **(summary_metrics or {})}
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
        if self.should_prune:
            self.finish(status="cancelled", exit_reason="pruned_asha")
        else:
            self.finish(status="completed")
        return False


def init(
    experiment_id: str,
    name: str,
    *,
    token: str | None = None,
    base_url: str | None = None,
    hyperparameters: dict[str, Any] | None = None,
    tags: list[str] | None = None,
    spool_dir: str | os.PathLike[str] = ".flux_spool",
    auto_provenance: bool = True,
    flush_interval: float = 1.5,
) -> FluxRun:
    resolved_token = token or os.environ["FLUX_EXPERIMENT_TOKEN"]
    transport = FluxHttpTransport(base_url or DEFAULT_FLUX_URL, resolved_token)
    prov = capture_provenance() if auto_provenance else {}
    payload: dict[str, Any] = {
        "experimentId": experiment_id,
        "name": name,
        "hyperparameters": hyperparameters or {},
        "tags": tags or [],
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
    spool_dir: str | os.PathLike[str] = ".flux_spool",
    flush_interval: float = 1.5,
) -> FluxRun:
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
    return FluxRun(transport, run_data, Path(spool_dir), flush_interval=flush_interval)
${PYTHON_ECOSYSTEM_INTEGRATIONS_SOURCE}`;
}
