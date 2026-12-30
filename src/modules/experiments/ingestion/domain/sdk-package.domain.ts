// ============================================================================
// Pure Domain: Installable PEP 621 Python Package Archive (`flux-exp-sdk-python.zip`)
// Includes `pyproject.toml`, `flux_exp/__init__.py`, `flux_exp/py.typed`,
// & `flux_exp/cli.py` (`flux-exp sync` offline HPC drainer).
// ============================================================================

import { strToU8, zipSync } from 'fflate';
import { buildPythonFluxSdkSource } from './sdk-bundle.domain';

export function buildInstallablePythonSdkPackageFiles(
  defaultApiBaseUrl: string,
): Readonly<Record<string, string>> {
  const pyprojectToml = [
    '[build-system]',
    'requires = ["setuptools>=68"]',
    'build-backend = "setuptools.build_meta"',
    '',
    '[project]',
    'name = "flux-exp"',
    'version = "1.4.0"',
    'description = "Zero-dependency resilient experiment tracking & HPO SDK for Flux Research Workspace"',
    'readme = "README.md"',
    'requires-python = ">=3.10"',
    'license = { text = "MIT" }',
    'dependencies = []',
    '',
    '[project.scripts]',
    'flux-exp = "flux_exp.cli:main"',
    '',
    '[tool.setuptools.packages.find]',
    'where = ["."]',
    'include = ["flux_exp*"]',
    '',
    '[tool.setuptools.package-data]',
    'flux_exp = ["py.typed"]',
    '',
  ].join('\n');

  const cliPy = [
    '"""CLI utility for draining air-gapped HPC offline spools (`flux-exp sync`)."""',
    'from __future__ import annotations',
    'import argparse, hashlib, json, os, sys',
    'from pathlib import Path',
    'from . import DEFAULT_FLUX_URL, FluxHttpTransport, JsonlOfflineSpool',
    '',
    'def sync_spool_dir(spool_dir: Path, transport: FluxHttpTransport) -> tuple[int, int]:',
    '    files_synced = 0',
    '    records_synced = 0',
    '    for jsonl in sorted(spool_dir.glob("*.jsonl")):',
    '        run_id = jsonl.stem',
    '        spool = JsonlOfflineSpool(jsonl)',
    '        while True:',
    '            records, count = spool.read_pending(max_records=250)',
    '            if count == 0:',
    '                break',
    '            metrics, logs, evaluations = [], [], []',
    '            for rec in records:',
    '                if rec.get("kind") == "metrics":',
    '                    metrics.extend(rec.get("items") or [])',
    '                elif rec.get("kind") == "logs":',
    '                    logs.extend(rec.get("items") or [])',
    '                elif rec.get("kind") == "evaluations":',
    '                    evaluations.extend(rec.get("items") or [])',
    '            batch_key = "flux-sdk-" + hashlib.sha256(',
    '                json.dumps(records, sort_keys=True, separators=(",", ":")).encode("utf-8")',
    '            ).hexdigest()',
    '            transport.request_json(',
    '                "POST",',
    '                f"/runs/{run_id}/batch",',
    '                {"metrics": metrics, "logs": logs, "evaluations": evaluations},',
    '                {"Idempotency-Key": f"{run_id}:{batch_key}"},',
    '            )',
    '            spool.ack(count)',
    '            records_synced += count',
    '        files_synced += 1',
    '    return files_synced, records_synced',
    '',
    'def main(argv: list[str] | None = None) -> int:',
    '    parser = argparse.ArgumentParser(prog="flux-exp", description="Flux Experiments SDK CLI")',
    '    sub = parser.add_subparsers(dest="cmd", required=True)',
    '    p_sync = sub.add_parser("sync", help="Drain pending offline .flux_spool JSONL logs to Flux")',
    '    p_sync.add_argument("--spool-dir", default=".flux_spool")',
    '    p_sync.add_argument("--base-url", default=os.environ.get("FLUX_API_URL", DEFAULT_FLUX_URL))',
    '    p_sync.add_argument("--token", default=os.environ.get("FLUX_EXPERIMENT_TOKEN", ""))',
    '    args = parser.parse_args(argv)',
    '    if args.cmd == "sync":',
    '        if not args.token:',
    '            print("Missing --token or FLUX_EXPERIMENT_TOKEN", file=sys.stderr)',
    '            return 2',
    '        transport = FluxHttpTransport(args.base_url, args.token)',
    '        runs_cnt, rec_cnt = sync_spool_dir(Path(args.spool_dir), transport)',
    '        print(f"Synced {rec_cnt} buffered records across {runs_cnt} run spool(s).")',
    '        return 0',
    '    return 1',
    '',
    'if __name__ == "__main__":',
    '    sys.exit(main())',
    '',
  ].join('\n');

  const readmeMd = [
    '# Flux Experiments Python SDK (`flux-exp`)',
    '',
    '## Installation',
    '',
    '```bash',
    'pip install ./flux-exp-sdk-python.zip',
    '```',
    '',
    '## Multi-GPU DDP Usage & Offline Spool Sync',
    '',
    '```python',
    'import flux_exp',
    '',
    'with flux_exp.init(experiment_id="...", name="resnet50-ddp") as run:',
    '    run.log({"train/loss": 0.214, "val/acc": 0.941}, step=100)',
    '    run.log_confusion_matrix("val/cm", ["neg", "pos"], [[92, 8], [5, 95]], step=100)',
    '```',
    '',
    'On air-gapped HPC nodes, drain buffered `.flux_spool` files once network access returns:',
    '',
    '```bash',
    'flux-exp sync --spool-dir .flux_spool',
    '```',
    '',
  ].join('\n');

  return {
    'flux-exp/pyproject.toml': pyprojectToml,
    'flux-exp/README.md': readmeMd,
    'flux-exp/flux_exp/__init__.py':
      buildPythonFluxSdkSource(defaultApiBaseUrl),
    'flux-exp/flux_exp/py.typed': '',
    'flux-exp/flux_exp/cli.py': cliPy,
  };
}

export function buildInstallablePythonSdkZipBuffer(
  defaultApiBaseUrl: string,
): Buffer {
  const files = buildInstallablePythonSdkPackageFiles(defaultApiBaseUrl);
  const zipEntries: Record<string, Uint8Array> = {};
  for (const [path, content] of Object.entries(files)) {
    zipEntries[path] = strToU8(content);
  }
  return Buffer.from(zipSync(zipEntries, { level: 6 }));
}
