// ============================================================================
// Pure Domain: Python SDK DDP Detection, Cross-Process Spool & HTTP Transport
// ============================================================================

export const PYTHON_SPOOL_AND_TRANSPORT_SOURCE = `
def _detect_ddp_env() -> tuple[int, int, str | None]:
    rank = int(os.environ.get("RANK", os.environ.get("SLURM_PROCID", "0")) or "0")
    world = int(os.environ.get("WORLD_SIZE", os.environ.get("SLURM_NTASKS", "1")) or "1")
    group = os.environ.get("FLUX_DDP_GROUP") or (
        f"ddp-{os.environ.get('MASTER_ADDR', 'local')}-{os.environ.get('MASTER_PORT', '29500')}"
        if world > 1
        else None
    )
    return rank, world, group


@contextmanager
def _cross_process_file_lock(lock_path: Path) -> Iterator[None]:
    lock_path.parent.mkdir(parents=True, exist_ok=True)
    fh = lock_path.open("a+b")
    try:
        if os.name == "nt":
            import msvcrt
            fh.seek(0)
            msvcrt.locking(fh.fileno(), msvcrt.LK_LOCK, 1)
        else:
            import fcntl
            fcntl.flock(fh.fileno(), fcntl.LOCK_EX)
        yield
    finally:
        try:
            if os.name == "nt":
                import msvcrt
                fh.seek(0)
                msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                import fcntl
                fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
        except Exception:
            pass
        fh.close()


def _detect_compute_platform() -> dict[str, Any]:
    forced = os.environ.get("FLUX_SIMULATED_PLATFORM", "").strip().lower()
    if forced == "google_colab" or any(
        os.environ.get(k) for k in ("COLAB_RELEASE_TAG", "COLAB_GPU", "COLAB_BACKEND_VERSION")
    ):
        return {
            "provider": "google_colab",
            "label": "Google Colab",
            "runtime": os.environ.get("COLAB_RELEASE_TAG") or os.environ.get("COLAB_BACKEND_VERSION") or "colab-runtime",
            "notebook": os.environ.get("COLAB_NOTEBOOK_NAME") or None,
        }
    if forced == "kaggle" or any(
        os.environ.get(k) for k in ("KAGGLE_KERNEL_RUN_TYPE", "KAGGLE_URL_BASE")
    ):
        return {
            "provider": "kaggle",
            "label": "Kaggle Kernel",
            "runType": os.environ.get("KAGGLE_KERNEL_RUN_TYPE") or "Interactive",
            "kernelSlug": os.environ.get("KAGGLE_KERNEL_SLUG") or None,
        }
    if forced == "slurm_hpc" or os.environ.get("SLURM_JOB_ID"):
        return {
            "provider": "slurm_hpc",
            "label": "Slurm HPC",
            "jobId": os.environ.get("SLURM_JOB_ID") or None,
            "partition": os.environ.get("SLURM_JOB_PARTITION") or None,
            "nodelist": os.environ.get("SLURM_NODELIST") or None,
        }
    if os.environ.get("LIGHTNING_CLOUD_URL") or os.environ.get("SPACE_ID") or os.environ.get("RUNPOD_POD_ID"):
        label = (
            "Lightning Studio"
            if os.environ.get("LIGHTNING_CLOUD_URL")
            else ("HF Spaces" if os.environ.get("SPACE_ID") else "RunPod GPU")
        )
        return {
            "provider": "cloud_gpu",
            "label": label,
            "instance": os.environ.get("RUNPOD_POD_ID") or os.environ.get("SPACE_ID") or None,
        }
    return {"provider": "local", "label": "Local Workstation"}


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

    gpu_info = os.environ.get("FLUX_DEVICE_OVERRIDE") or _run_cmd(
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
            "computePlatform": _detect_compute_platform(),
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
    """Crash-safe & multi-process locked local JSONL write-ahead log."""

    def __init__(self, spool_path: Path) -> None:
        self.path = spool_path
        self.lock_path = spool_path.with_suffix(".lock")
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.Lock()

    def append(self, record: dict[str, Any]) -> None:
        line = json.dumps(record, separators=(",", ":")) + "\\n"
        with self._lock, _cross_process_file_lock(self.lock_path):
            with self.path.open("a", encoding="utf-8") as fh:
                fh.write(line)

    def read_pending(self, max_records: int = 250) -> tuple[list[dict[str, Any]], int]:
        with self._lock, _cross_process_file_lock(self.lock_path):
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
        with self._lock, _cross_process_file_lock(self.lock_path):
            if not self.path.exists():
                return
            lines = self.path.read_text(encoding="utf-8").splitlines()
            remaining = lines[consumed_lines:]
            if not remaining:
                self.path.unlink(missing_ok=True)
            else:
                tmp_path = self.path.with_suffix(".tmp")
                tmp_path.write_text("\\n".join(remaining) + "\\n", encoding="utf-8")
                os.replace(tmp_path, self.path)


class FluxHttpTransport:
    def __init__(self, base_url: str, token: str, timeout: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.ingest_url = self.base_url + "/api/v1/experiments/ingest"
        self.token = token
        self.timeout = timeout

    def request_json(
        self,
        method: str,
        path: str,
        payload: dict[str, Any] | None = None,
        headers: dict[str, str] | None = None,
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
                **(headers or {}),
            },
        )
        with urllib.request.urlopen(req, timeout=self.timeout) as resp:
            raw = json.loads(resp.read().decode("utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("data"), dict):
            return raw["data"]
        return raw if isinstance(raw, dict) else {}

    def put_raw_bytes_with_retry(
        self, url: str, data: bytes, mime_type: str, max_retries: int = 3
    ) -> str:
        target_url = f"{self.base_url}{url}" if url.startswith("/") else url
        attempt = 0
        while True:
            try:
                req = urllib.request.Request(
                    target_url,
                    data=data,
                    method="PUT",
                    headers={"Content-Type": mime_type, "Content-Length": str(len(data))},
                )
                with urllib.request.urlopen(req, timeout=max(60.0, self.timeout)) as resp:
                    return (resp.headers.get("ETag") or "").strip('"')
            except (urllib.error.URLError, TimeoutError, OSError):
                attempt += 1
                if attempt > max_retries:
                    raise
                time.sleep(min(6.0, 0.3 * (2 ** (attempt - 1))) + random.uniform(0, 0.05))
`;
