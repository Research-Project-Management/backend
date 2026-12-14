// ============================================================================
// Pure Domain: ACM Artifact Badging v1.1 2-Tier Rubric & Capsule Archive Files
// Reference: ACM Artifact Review and Badging v1.1 (Functional & Reusable)
// ============================================================================

import { Cite } from '@citation-js/core';
import '@citation-js/plugin-bibtex';
import {
  buildCapsuleVerifierScript,
  buildRoCrateMetadataJson,
} from './rocrate-attestation.domain';

export type AcmBadgeId = 'artifacts_functional' | 'artifacts_reusable';

export interface AcmCompletenessEvaluation {
  readonly score: number;
  readonly functionalScore: number;
  readonly reusableScore: number;
  readonly badges: readonly AcmBadgeId[];
  readonly missing: readonly string[];
  readonly reusableMissing: readonly string[];
}

export interface CapsuleArchiveManifestInput {
  readonly schemaVersion: '1.0';
  readonly generatedAt: string;
  readonly run: { readonly name: string };
  readonly code: { readonly gitCommit: string | null };
  readonly environment: { readonly baseImage: string | null };
  readonly artifacts: ReadonlyArray<{
    readonly name: string;
    readonly version: string;
    readonly sha256: string | null;
  }>;
}

export interface BuildCapsuleArchiveFilesInput {
  readonly capsuleName: string;
  readonly filenameSlug: string;
  readonly manifest: CapsuleArchiveManifestInput;
  readonly readmeMarkdown: string;
  readonly reproCommand?: string | null;
  readonly gitDiffPatch?: string | null;
  readonly envLockText?: string | null;
}

export function evaluateAcmCapsuleRubric(params: {
  gitCommit: string | null;
  baseImage: string | null;
  pythonVersion: string | null;
  hasHyperparameters: boolean;
  hasSummaryMetrics: boolean;
  hasArtifacts: boolean;
  allArtifactsVerifiedSha256: boolean;
  hasReproCommand: boolean;
  hasEnvLock: boolean;
  hasVerifiedProtocol: boolean;
}): AcmCompletenessEvaluation {
  // Core 5 checks keep 100% backwards-compatibility with baseline completeness.score
  const coreChecks: Array<{ label: string; ok: boolean }> = [
    { label: 'gitCommit', ok: Boolean(params.gitCommit) },
    {
      label: 'environment',
      ok: Boolean(params.baseImage || params.pythonVersion),
    },
    { label: 'hyperparameters', ok: params.hasHyperparameters },
    { label: 'summaryMetrics', ok: params.hasSummaryMetrics },
    { label: 'artifacts', ok: params.hasArtifacts },
  ];
  const missing = coreChecks.filter((c) => !c.ok).map((c) => c.label);
  const score = Math.round(
    ((coreChecks.length - missing.length) / coreChecks.length) * 100,
  );

  // ACM v1.1 Functional (0-100)
  let functionalPoints = 0;
  if (params.gitCommit) functionalPoints += 20;
  if (params.baseImage || params.pythonVersion) functionalPoints += 20;
  if (params.hasHyperparameters && params.hasSummaryMetrics)
    functionalPoints += 20;
  if (params.hasArtifacts) functionalPoints += 20;
  if (params.allArtifactsVerifiedSha256 || params.hasReproCommand)
    functionalPoints += 20;
  const functionalScore = Math.min(100, functionalPoints);

  // ACM v1.1 Reusable (0-100)
  const reusableMissing: string[] = [...missing];
  if (!params.hasEnvLock) reusableMissing.push('envLockfile');
  if (!params.hasReproCommand) reusableMissing.push('reproCommand');
  if (!params.hasVerifiedProtocol) reusableMissing.push('verifiedProtocol');

  let reusablePoints = Math.round(functionalScore * 0.5);
  if (params.hasEnvLock) reusablePoints += 15;
  if (params.hasReproCommand) reusablePoints += 15;
  if (params.hasVerifiedProtocol) reusablePoints += 20;
  const reusableScore = Math.min(100, reusablePoints);

  const badges: AcmBadgeId[] = [];
  if (functionalScore >= 80) badges.push('artifacts_functional');
  if (reusableScore >= 85) badges.push('artifacts_reusable');

  return {
    score,
    functionalScore,
    reusableScore,
    badges,
    missing,
    reusableMissing,
  };
}

const SAFE_GIT_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9._/@^-]{2,63}$/;
const SHA256_HEX_RE = /^[a-fA-F0-9]{8,128}$/;

function stripControlChars(raw: string, replacement: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i += 1) {
    const code = raw.charCodeAt(i);
    out += code < 32 || code === 127 ? replacement : raw[i];
  }
  return out;
}

function posixSingleQuote(raw: string): string {
  const oneLine = stripControlChars(raw, ' ');
  return `'${oneLine.replace(/'/g, `'\\''`)}'`;
}

function sanitizeArchiveSegment(raw: string): string {
  return (
    stripControlChars(raw, '_')
      .replace(/[/\\]/g, '_')
      .replace(/\.\./g, '_')
      .trim() || 'artifact'
  );
}

export function buildCapsuleArchiveFileMap(
  input: BuildCapsuleArchiveFilesInput,
): Readonly<Record<string, string>> {
  const { manifest, capsuleName, filenameSlug } = input;
  const rawCommit = manifest.code.gitCommit?.trim() ?? '';
  const gitCommit =
    rawCommit && SAFE_GIT_REF_RE.test(rawCommit) && !rawCommit.startsWith('-')
      ? rawCommit
      : null;
  const baseImage = manifest.environment.baseImage
    ? stripControlChars(manifest.environment.baseImage, ' ')
    : null;
  const command =
    input.reproCommand?.trim() ||
    `python train.py --run-name ${posixSingleQuote(manifest.run.name)}`;

  const shaLines = manifest.artifacts
    .filter(
      (a) =>
        typeof a.sha256 === 'string' && SHA256_HEX_RE.test(a.sha256.trim()),
    )
    .map(
      (a) =>
        `${a.sha256!.trim().toLowerCase()}  artifacts/${sanitizeArchiveSegment(a.name)}-${sanitizeArchiveSegment(a.version)}`,
    );

  const reproduceScript = [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    `echo ${posixSingleQuote(`==> Reproducing Flux Capsule: ${capsuleName}`)}`,
    ...(gitCommit ? [`git checkout -- ${posixSingleQuote(gitCommit)}`] : []),
    ...(input.gitDiffPatch?.trim()
      ? [
          'if [ -f git.patch ]; then git apply --check git.patch && git apply git.patch; fi',
        ]
      : []),
    ...(input.envLockText?.trim()
      ? [
          'if [ -f requirements.lock.txt ]; then python -m pip install -r requirements.lock.txt; fi',
        ]
      : []),
    ...(shaLines.length > 0
      ? [
          'if [ -f SHA256SUMS ] && [ -d artifacts ]; then sha256sum -c SHA256SUMS; fi',
        ]
      : []),
    ...(baseImage
      ? [
          `# Optional container execution: docker run --rm --gpus all -v "$PWD":/workspace -w /workspace ${posixSingleQuote(baseImage)}`,
        ]
      : []),
    `echo "==> Executing reproduction command"`,
    command,
    '',
  ].join('\n');

  const releaseDate = manifest.generatedAt.slice(0, 10);
  const [yearStr, monthStr, dayStr] = releaseDate.split('-');
  const dateParts = [
    Number(yearStr) || 2026,
    Number(monthStr) || 1,
    Number(dayStr) || 1,
  ];
  const abstractText = `Reproducibility capsule generated by Flux Research Workspace for run ${manifest.run.name}.`;

  // YAML 1.2 is a strict superset of JSON double-quoted scalars (safe for colons, newlines, control chars)
  const citationCff = [
    'cff-version: 1.2.0',
    `message: ${JSON.stringify('If you use or reproduce this experiment artifact, please cite it using this metadata.')}`,
    `title: ${JSON.stringify(capsuleName)}`,
    'type: software',
    `date-released: ${JSON.stringify(releaseDate)}`,
    ...(gitCommit ? [`commit: ${JSON.stringify(gitCommit)}`] : []),
    `abstract: ${JSON.stringify(abstractText)}`,
    '',
  ].join('\n');

  const cslRecord = {
    id: filenameSlug.replace(/[^a-zA-Z0-9_-]/g, '_') || 'flux_capsule',
    type: 'software',
    title: capsuleName,
    author: [{ literal: 'Flux Research Workspace' }],
    issued: { 'date-parts': [dateParts] },
    version: gitCommit ? gitCommit.slice(0, 12) : '1.0.0',
    abstract: abstractText,
  };
  const bibtexText = `${String(new Cite([cslRecord]).format('bibtex')).trim()}\n`;

  const verifierPy = buildCapsuleVerifierScript({
    capsuleName,
    filenameSlug,
  });

  const files: Record<string, string> = {
    [`${filenameSlug}/capsule.json`]: `${JSON.stringify(manifest, null, 2)}\n`,
    [`${filenameSlug}/README.md`]: input.readmeMarkdown,
    [`${filenameSlug}/reproduce.sh`]: reproduceScript,
    [`${filenameSlug}/verify_repro.py`]: verifierPy,
    [`${filenameSlug}/CITATION.cff`]: citationCff,
    [`${filenameSlug}/references.bib`]: bibtexText,
  };

  if (shaLines.length > 0) {
    files[`${filenameSlug}/SHA256SUMS`] = `${shaLines.join('\n')}\n`;
  }
  if (input.gitDiffPatch?.trim()) {
    files[`${filenameSlug}/git.patch`] = `${input.gitDiffPatch.trimEnd()}\n`;
  }
  if (input.envLockText?.trim()) {
    files[`${filenameSlug}/requirements.lock.txt`] =
      `${input.envLockText.trimEnd()}\n`;
  }

  files[`${filenameSlug}/ro-crate-metadata.json`] = buildRoCrateMetadataJson({
    capsuleName,
    filenameSlug,
    generatedAt: manifest.generatedAt,
    runName: manifest.run.name,
    gitCommit,
    baseImage,
    reproCommand: command,
    filePaths: Object.keys(files),
    artifacts: manifest.artifacts,
  });

  return files;
}
