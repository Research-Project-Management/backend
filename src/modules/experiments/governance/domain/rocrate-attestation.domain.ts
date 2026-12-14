// ============================================================================
// Pure Domain: W3C RO-Crate 1.1 JSON-LD Metadata, Self-Verifying `verify_repro.py`,
// Server-Side Metric Tolerance Attestation, & Tamper-Evident SHA-256 Audit Chain
// ============================================================================

import * as crypto from 'node:crypto';
import { canonicalize } from 'json-canonicalize';

export interface RoCrateBuildInput {
  readonly capsuleName: string;
  readonly filenameSlug: string;
  readonly generatedAt: string;
  readonly runName: string;
  readonly gitCommit: string | null;
  readonly baseImage: string | null;
  readonly reproCommand: string;
  readonly filePaths: readonly string[];
  readonly artifacts: ReadonlyArray<{
    readonly name: string;
    readonly version: string;
    readonly sha256: string | null;
  }>;
  readonly summaryMetrics?: Readonly<Record<string, number>>;
}

export function buildRoCrateMetadataJson(input: RoCrateBuildInput): string {
  const relativeFiles = input.filePaths.map((fp) =>
    fp.startsWith(`${input.filenameSlug}/`)
      ? fp.slice(input.filenameSlug.length + 1)
      : fp,
  );

  const hasPart = [
    ...relativeFiles.map((f) => ({ '@id': f })),
    ...input.artifacts.map((a) => ({
      '@id': `artifacts/${a.name}-${a.version}`,
    })),
  ];

  const fileEntities = relativeFiles.map((f) => ({
    '@id': f,
    '@type':
      f.endsWith('.py') || f.endsWith('.sh')
        ? ['File', 'SoftwareSourceCode']
        : 'File',
    name: f,
    encodingFormat: f.endsWith('.json')
      ? 'application/json'
      : f.endsWith('.md')
        ? 'text/markdown'
        : f.endsWith('.py')
          ? 'text/x-python'
          : f.endsWith('.sh')
            ? 'application/x-sh'
            : 'text/plain',
  }));

  const artifactEntities = input.artifacts.map((a) => ({
    '@id': `artifacts/${a.name}-${a.version}`,
    '@type': 'File',
    name: `${a.name} (${a.version})`,
    version: a.version,
    ...(a.sha256 ? { sha256: a.sha256 } : {}),
  }));

  const graph: Array<Record<string, unknown>> = [
    {
      '@id': 'ro-crate-metadata.json',
      '@type': 'CreativeWork',
      conformsTo: { '@id': 'https://w3id.org/ro/crate/1.1' },
      about: { '@id': './' },
    },
    {
      '@id': './',
      '@type': 'Dataset',
      name: input.capsuleName,
      description: `Reproducibility Research Object Crate for experiment run "${input.runName}"`,
      datePublished: input.generatedAt,
      license: 'https://spdx.org/licenses/MIT.html',
      hasPart,
      mentions: { '@id': '#reproduction-action' },
    },
    {
      '@id': '#reproduction-action',
      '@type': 'CreateAction',
      name: `Execute ${input.runName}`,
      instrument: { '@id': 'reproduce.sh' },
      description: input.reproCommand,
      ...(input.gitCommit ? { codeVersion: input.gitCommit } : {}),
      ...(input.baseImage ? { containerImage: input.baseImage } : {}),
      result: input.artifacts.map((a) => ({
        '@id': `artifacts/${a.name}-${a.version}`,
      })),
    },
    ...fileEntities,
    ...artifactEntities,
  ];

  return `${JSON.stringify(
    {
      '@context': 'https://w3id.org/ro/crate/1.1/context',
      '@graph': graph,
    },
    null,
    2,
  )}\n`;
}

export function buildCapsuleVerifierScript(params: {
  readonly capsuleName: string;
  readonly filenameSlug: string;
}): string {
  return [
    '#!/usr/bin/env python3',
    '"""Independent Reproducibility Verifier for Flux Capsule."""',
    'from __future__ import annotations',
    'import argparse, hashlib, json, os, platform, subprocess, sys, urllib.request',
    'from datetime import datetime, timezone',
    'from pathlib import Path',
    '',
    `CAPSULE_NAME = ${JSON.stringify(params.capsuleName)}`,
    '',
    'def verify_sha256sums(root: Path) -> tuple[bool, list[str]]:',
    '    sums_file = root / "SHA256SUMS"',
    '    if not sums_file.exists():',
    '        return True, []',
    '    root_resolved = root.resolve()',
    '    failures: list[str] = []',
    '    for line in sums_file.read_text(encoding="utf-8").splitlines():',
    '        parts = line.strip().split(None, 1)',
    '        if len(parts) != 2:',
    '            continue',
    '        expected, rel_path = parts[0], parts[1].strip()',
    '        if not rel_path or rel_path.startswith(("/", "\\\\")):',
    '            failures.append(f"unsafe_path:{rel_path}")',
    '            continue',
    '        target = (root / rel_path).resolve()',
    '        if not target.is_relative_to(root_resolved):',
    '            failures.append(f"unsafe_path:{rel_path}")',
    '            continue',
    '        if not target.exists():',
    '            failures.append(f"missing:{rel_path}")',
    '            continue',
    '        h = hashlib.sha256()',
    '        with target.open("rb") as fh:',
    '            for chunk in iter(lambda: fh.read(1024 * 1024), b""):',
    '                h.update(chunk)',
    '        if h.hexdigest().lower() != expected.lower():',
    '            failures.append(f"mismatch:{rel_path}")',
    '    return len(failures) == 0, failures',
    '',
    'def main() -> int:',
    '    parser = argparse.ArgumentParser(description="Verify Flux Reproducibility Capsule")',
    '    parser.add_argument("--metrics-json", required=True, help="Path to reproduced JSON metrics")',
    '    parser.add_argument("--tolerance", type=float, default=0.02, help="Relative tolerance")',
    '    parser.add_argument("--execute", action="store_true", help="Run bash reproduce.sh before verifying")',
    '    parser.add_argument("--flux-url", default=os.environ.get("FLUX_URL", ""))',
    '    parser.add_argument("--capsule-id", default=os.environ.get("FLUX_CAPSULE_ID", ""))',
    '    parser.add_argument("--token", default=os.environ.get("FLUX_EXP_TOKEN", ""))',
    '    args = parser.parse_args()',
    '    root = Path(__file__).resolve().parent',
    '    if args.execute:',
    '        subprocess.run(["bash", str(root / "reproduce.sh")], cwd=root, check=True)',
    '    checksums_ok, checksum_errors = verify_sha256sums(root)',
    '    capsule = json.loads((root / "capsule.json").read_text(encoding="utf-8"))',
    '    claimed = (capsule.get("metrics") or capsule.get("run", {}).get("summaryMetrics") or {})',
    '    observed = json.loads(Path(args.metrics_json).read_text(encoding="utf-8"))',
    '    drifts: dict[str, float] = {}',
    '    metrics_ok = True',
    '    for k, target_val in claimed.items():',
    '        if not isinstance(target_val, (int, float)):',
    '            continue',
    '        if k not in observed:',
    '            metrics_ok = False',
    '            continue',
    '        obs_val = float(observed[k])',
    '        denom = max(1e-6, abs(float(target_val)))',
    '        rel_err = abs(obs_val - float(target_val)) / denom',
    '        drifts[k] = round(rel_err, 6)',
    '        if rel_err > args.tolerance:',
    '            metrics_ok = False',
    '    report = {',
    `        "capsuleSlug": ${JSON.stringify(params.filenameSlug)},`,
    '        "verifiedAt": datetime.now(timezone.utc).isoformat(),',
    '        "checksumsPassed": checksums_ok,',
    '        "checksumErrors": checksum_errors,',
    '        "metricsPassed": metrics_ok,',
    '        "tolerance": args.tolerance,',
    '        "relativeDrifts": drifts,',
    '        "observedMetrics": observed,',
    '        "verifierHost": platform.node(),',
    '        "pythonVersion": platform.python_version(),',
    '    }',
    '    canonical = json.dumps(report, sort_keys=True).encode("utf-8")',
    '    report["attestationHash"] = hashlib.sha256(canonical).hexdigest()',
    '    (root / "attestation.json").write_text(json.dumps(report, indent=2) + "\\n", encoding="utf-8")',
    '    if args.flux_url and args.capsule_id and args.token:',
    '        url = f"{args.flux_url.rstrip(\'/\')}/api/v1/experiments/ingest/capsules/{args.capsule_id}/attest"',
    '        req = urllib.request.Request(url, data=json.dumps(report).encode("utf-8"), method="POST",',
    '            headers={"Content-Type": "application/json", "x-experiment-token": args.token})',
    '        urllib.request.urlopen(req, timeout=15).read()',
    '    passed = checksums_ok and metrics_ok',
    "    print(f\"Verification {'PASSED' if passed else 'FAILED'} — hash={report['attestationHash'][:12]}\")",
    '    return 0 if passed else 1',
    '',
    'if __name__ == "__main__":',
    '    sys.exit(main())',
    '',
  ].join('\n');
}

export interface AttestationEvaluationResult {
  readonly status: 'verified' | 'failed';
  readonly attestationHash: string;
  readonly checksumsPassed: boolean;
  readonly metricsPassed: boolean;
  readonly maxRelativeDrift: number;
  readonly comparedKeys: readonly string[];
  readonly missingKeys: readonly string[];
  readonly relativeDrifts: Readonly<Record<string, number>>;
}

export function evaluateCapsuleAttestation(params: {
  readonly capsuleId: string;
  readonly claimedMetrics: Readonly<Record<string, number>>;
  readonly observedMetrics: Readonly<Record<string, number>>;
  readonly checksumsPassed?: boolean;
  readonly tolerance?: number;
  readonly verifiedAtIso: string;
}): AttestationEvaluationResult {
  const tolerance = Math.min(0.5, Math.max(1e-6, params.tolerance ?? 0.02));
  const checksumsPassed = params.checksumsPassed !== false;

  const comparedKeys: string[] = [];
  const missingKeys: string[] = [];
  const relativeDrifts: Record<string, number> = {};
  let maxDrift = 0;
  let metricsPassed = true;

  const claimedEntries = Object.entries(params.claimedMetrics).filter(
    ([, v]) => typeof v === 'number' && Number.isFinite(v),
  );
  if (claimedEntries.length === 0) {
    metricsPassed = false;
  }

  for (const [key, claimedVal] of claimedEntries) {
    const obsVal = params.observedMetrics[key];
    if (typeof obsVal !== 'number' || !Number.isFinite(obsVal)) {
      missingKeys.push(key);
      metricsPassed = false;
      continue;
    }
    comparedKeys.push(key);
    const denom = Math.max(1e-6, Math.abs(claimedVal));
    const relDrift = Math.abs(obsVal - claimedVal) / denom;
    const rounded = Number(relDrift.toFixed(6));
    relativeDrifts[key] = rounded;
    if (rounded > maxDrift) maxDrift = rounded;
    if (relDrift > tolerance) {
      metricsPassed = false;
    }
  }

  const passed = checksumsPassed && metricsPassed;
  const canonicalPayload = canonicalize({
    capsuleId: params.capsuleId,
    status: passed ? 'verified' : 'failed',
    checksumsPassed,
    metricsPassed,
    relativeDrifts,
    tolerance,
    verifiedAtIso: params.verifiedAtIso,
  });
  const attestationHash = crypto
    .createHash('sha256')
    .update(canonicalPayload, 'utf8')
    .digest('hex');

  return {
    status: passed ? 'verified' : 'failed',
    attestationHash,
    checksumsPassed,
    metricsPassed,
    maxRelativeDrift: Number(maxDrift.toFixed(6)),
    comparedKeys,
    missingKeys,
    relativeDrifts,
  };
}

export interface AuditChainEntryInput {
  readonly prevHash: string;
  readonly spaceId: string;
  readonly entityType: string;
  readonly entityId: string;
  readonly actorId: string;
  readonly action: string;
  readonly details: Readonly<Record<string, unknown>>;
  readonly createdAtIso: string;
}

export function computeAuditChainHash(entry: AuditChainEntryInput): string {
  const canonical = canonicalize({
    prevHash: entry.prevHash,
    spaceId: entry.spaceId,
    entityType: entry.entityType,
    entityId: entry.entityId,
    actorId: entry.actorId,
    action: entry.action,
    details: entry.details,
    createdAtIso: entry.createdAtIso,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function verifyAuditHashChain(
  entriesChronological: ReadonlyArray<
    AuditChainEntryInput & { readonly entryHash: string }
  >,
): { readonly valid: boolean; readonly brokenAtIndex: number | null } {
  let expectedPrev = 'GENESIS';
  for (let i = 0; i < entriesChronological.length; i += 1) {
    const item = entriesChronological[i];
    if (item.prevHash !== expectedPrev) {
      return { valid: false, brokenAtIndex: i };
    }
    const recomputed = computeAuditChainHash(item);
    if (recomputed !== item.entryHash) {
      return { valid: false, brokenAtIndex: i };
    }
    expectedPrev = item.entryHash;
  }
  return { valid: true, brokenAtIndex: null };
}
