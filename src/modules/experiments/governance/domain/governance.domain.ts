import {
  sampleCorrelation,
  sampleRankCorrelation,
  sampleVariance,
} from 'simple-statistics';
import type {
  MetricMap,
  ParamMap,
  RunId,
  RunSummary,
} from '../../core/types/experiments.type';
import {
  type AcmBadgeId,
  evaluateAcmCapsuleRubric,
} from './capsule-archive.domain';

export interface CapsuleArtifactRef {
  readonly id: string;
  readonly kind: string;
  readonly name: string;
  readonly version: string;
  readonly role: string;
  readonly sha256: string | null;
}

export interface CapsuleManifest {
  readonly schemaVersion: '1.0';
  readonly generatedAt: string;
  readonly run: {
    readonly id: RunId;
    readonly name: string;
    readonly status: string;
    readonly hyperparameters: ParamMap;
    readonly summaryMetrics: MetricMap;
  };
  readonly code: {
    readonly gitBranch: string | null;
    readonly gitCommit: string | null;
  };
  readonly environment: {
    readonly baseImage: string | null;
    readonly dockerDigest: string | null;
    readonly pythonVersion: string | null;
    readonly cudaVersion: string | null;
  };
  readonly artifacts: readonly CapsuleArtifactRef[];
  readonly completeness: {
    readonly score: number;
    readonly functionalScore?: number;
    readonly reusableScore?: number;
    readonly badges?: readonly AcmBadgeId[];
    readonly missing: readonly string[];
    readonly reusableMissing?: readonly string[];
  };
}

export class CapsuleManifestBuilder {
  private runData?: CapsuleManifest['run'];
  private codeData: CapsuleManifest['code'] = {
    gitBranch: null,
    gitCommit: null,
  };
  private envData: CapsuleManifest['environment'] = {
    baseImage: null,
    dockerDigest: null,
    pythonVersion: null,
    cudaVersion: null,
  };
  private artifacts: CapsuleArtifactRef[] = [];
  private rubricFlags = {
    hasReproCommand: false,
    hasEnvLock: false,
    hasVerifiedProtocol: false,
  };

  withRun(run: CapsuleManifest['run']): this {
    this.runData = run;
    return this;
  }

  withCode(code: Partial<CapsuleManifest['code']>): this {
    this.codeData = {
      gitBranch: code.gitBranch ?? null,
      gitCommit: code.gitCommit ?? null,
    };
    return this;
  }

  withEnvironment(env: Partial<CapsuleManifest['environment']>): this {
    this.envData = {
      baseImage: env.baseImage ?? null,
      dockerDigest: env.dockerDigest ?? null,
      pythonVersion: env.pythonVersion ?? null,
      cudaVersion: env.cudaVersion ?? null,
    };
    return this;
  }

  withArtifacts(artifacts: readonly CapsuleArtifactRef[]): this {
    this.artifacts = [...artifacts];
    return this;
  }

  withRubricFlags(flags: {
    hasReproCommand?: boolean;
    hasEnvLock?: boolean;
    hasVerifiedProtocol?: boolean;
  }): this {
    this.rubricFlags = {
      hasReproCommand: Boolean(flags.hasReproCommand),
      hasEnvLock: Boolean(flags.hasEnvLock),
      hasVerifiedProtocol: Boolean(flags.hasVerifiedProtocol),
    };
    return this;
  }

  build(): CapsuleManifest {
    if (!this.runData)
      throw new Error('CapsuleManifestBuilder requires run data');

    const evalRubric = evaluateAcmCapsuleRubric({
      gitCommit: this.codeData.gitCommit,
      baseImage: this.envData.baseImage,
      pythonVersion: this.envData.pythonVersion,
      hasHyperparameters: Object.keys(this.runData.hyperparameters).length > 0,
      hasSummaryMetrics: Object.keys(this.runData.summaryMetrics).length > 0,
      hasArtifacts: this.artifacts.length > 0,
      allArtifactsVerifiedSha256:
        this.artifacts.length > 0 &&
        this.artifacts.every((a) => Boolean(a.sha256)),
      hasReproCommand: this.rubricFlags.hasReproCommand,
      hasEnvLock: this.rubricFlags.hasEnvLock,
      hasVerifiedProtocol: this.rubricFlags.hasVerifiedProtocol,
    });

    return {
      schemaVersion: '1.0',
      generatedAt: new Date().toISOString(),
      run: this.runData,
      code: this.codeData,
      environment: this.envData,
      artifacts: this.artifacts,
      completeness: evalRubric,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function slugifyCapsuleName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'capsule';
}

export interface BuildCapsuleReadmeInput {
  readonly name: string;
  readonly gitCommit: string | null;
  readonly baseImage: string | null;
  readonly pythonVersion: string | null;
  readonly cudaVersion: string | null;
  readonly dockerDigest: string | null;
  readonly manifest: unknown;
}

export function buildCapsuleReadme(input: BuildCapsuleReadmeInput): string {
  const manifestObj = isRecord(input.manifest) ? input.manifest : {};
  const runObj = isRecord(manifestObj.run) ? manifestObj.run : {};
  const codeObj = isRecord(manifestObj.code) ? manifestObj.code : {};
  const compObj = isRecord(manifestObj.completeness)
    ? manifestObj.completeness
    : {};
  const artifactsArr = Array.isArray(manifestObj.artifacts)
    ? manifestObj.artifacts
    : [];

  const runName =
    typeof runObj.name === 'string' ? runObj.name : 'Experiment Run';
  const runId = typeof runObj.id === 'string' ? runObj.id : '--';
  const gitBranch =
    typeof codeObj.gitBranch === 'string' ? codeObj.gitBranch : null;
  const gitCommit =
    input.gitCommit ??
    (typeof codeObj.gitCommit === 'string' ? codeObj.gitCommit : null);
  const score = typeof compObj.score === 'number' ? compObj.score : null;
  const missing = Array.isArray(compObj.missing)
    ? compObj.missing.filter((m): m is string => typeof m === 'string')
    : [];

  const lines: string[] = [
    `# Reproducibility Capsule: ${input.name}`,
    '',
    `- **Source Run:** \`${runName}\` (\`${runId}\`)`,
    ...(score !== null
      ? [
          `- **Completeness Score:** ${score}%${
            missing.length > 0 ? ` (missing: ${missing.join(', ')})` : ''
          }`,
        ]
      : []),
    '',
    '## 1. Environment & Runtime',
    '',
    `- **Base Container Image:** \`${input.baseImage ?? 'unspecified'}\``,
    `- **Docker Digest:** \`${input.dockerDigest ?? 'unspecified'}\``,
    `- **Python Version:** \`${input.pythonVersion ?? 'unspecified'}\``,
    `- **CUDA / Accelerator:** \`${input.cudaVersion ?? 'CPU / unspecified'}\``,
    '',
    '## 2. Source Code Checkout',
    '',
    `- **Git Branch:** \`${gitBranch ?? 'unspecified'}\``,
    `- **Git Commit:** \`${gitCommit ?? 'unspecified'}\``,
  ];

  if (gitCommit) {
    lines.push('', '```bash', `git checkout ${gitCommit}`, '```');
  }
  if (input.baseImage) {
    lines.push('', '```bash', `docker pull ${input.baseImage}`, '```');
  }

  const paramsObj = isRecord(runObj.hyperparameters)
    ? runObj.hyperparameters
    : {};
  const paramKeys = Object.keys(paramsObj).sort();
  if (paramKeys.length > 0) {
    lines.push(
      '',
      '## 3. Hyperparameters',
      '',
      '| Parameter | Value |',
      '| :--- | :--- |',
    );
    for (const key of paramKeys) {
      lines.push(`| \`${key}\` | \`${String(paramsObj[key])}\` |`);
    }
  }

  const metricsObj = isRecord(runObj.summaryMetrics)
    ? runObj.summaryMetrics
    : {};
  const metricKeys = Object.keys(metricsObj).sort();
  if (metricKeys.length > 0) {
    lines.push(
      '',
      '## 4. Target Summary Metrics',
      '',
      '| Metric | Value |',
      '| :--- | :--- |',
    );
    for (const key of metricKeys) {
      lines.push(`| \`${key}\` | \`${String(metricsObj[key])}\` |`);
    }
  }

  lines.push('', '## 5. Linked Artifacts & Checksums', '');
  if (artifactsArr.length === 0) {
    lines.push('_No versioned artifacts linked to this capsule._');
  } else {
    lines.push(
      '| Name | Version | Kind | Role | SHA-256 |',
      '| :--- | :--- | :--- | :--- | :--- |',
    );
    for (const item of artifactsArr) {
      if (!isRecord(item)) continue;
      const aName = typeof item.name === 'string' ? item.name : '--';
      const aVer = typeof item.version === 'string' ? item.version : '--';
      const aKind = typeof item.kind === 'string' ? item.kind : '--';
      const aRole = typeof item.role === 'string' ? item.role : '--';
      const aSha = typeof item.sha256 === 'string' ? item.sha256 : 'unverified';
      lines.push(
        `| \`${aName}\` | \`${aVer}\` | ${aKind} | ${aRole} | \`${aSha}\` |`,
      );
    }
  }

  return `${lines.join('\n')}\n`;
}

export interface ParameterImportanceItem {
  readonly key: string;
  readonly correlation: number;
}

const IGNORED_IMPORTANCE_KEYS: ReadonlySet<string> = new Set([
  'seed',
  'random_seed',
  'trial_id',
]);

/**
 * Computes hyperparameter importance via `simple-statistics` Spearman rank
 * correlation (capturing nonlinear / log-scale monotonic sensitivity such as `lr`)
 * alongside Pearson linear correlation.
 */
export function computeParameterImportance(
  runs: readonly RunSummary[],
  objectiveKey: string,
): ParameterImportanceItem[] {
  const validRuns = runs.filter((r) => {
    const y = r.summaryMetrics[objectiveKey];
    return typeof y === 'number' && Number.isFinite(y);
  });
  if (validRuns.length < 2) return [];

  const candidateKeys = new Set<string>();
  for (const run of validRuns) {
    for (const [k, v] of Object.entries(run.hyperparameters)) {
      if (
        !IGNORED_IMPORTANCE_KEYS.has(k) &&
        typeof v === 'number' &&
        Number.isFinite(v)
      ) {
        candidateKeys.add(k);
      }
    }
  }

  const results: ParameterImportanceItem[] = [];
  for (const key of candidateKeys) {
    const xs: number[] = [];
    const ys: number[] = [];
    for (const run of validRuns) {
      const x = run.hyperparameters[key];
      const y = run.summaryMetrics[objectiveKey];
      if (
        typeof x === 'number' &&
        Number.isFinite(x) &&
        typeof y === 'number' &&
        Number.isFinite(y)
      ) {
        xs.push(x);
        ys.push(y);
      }
    }
    if (xs.length < 2) continue;
    if (sampleVariance(xs) <= 1e-15 || sampleVariance(ys) <= 1e-15) continue;

    const pearson = Math.max(-1, Math.min(1, sampleCorrelation(xs, ys)));
    let rho = Number.NaN;
    try {
      rho = sampleRankCorrelation(xs, ys);
    } catch (_err) {
      // Fallback to Pearson when all ranks tie
    }
    const spearman = Number.isFinite(rho)
      ? Math.max(-1, Math.min(1, rho))
      : pearson;

    const effectiveCorr =
      Math.abs(spearman) >= Math.abs(pearson) ? spearman : pearson;
    results.push({
      key,
      correlation: Number(effectiveCorr.toFixed(4)),
    });
  }

  return results.sort(
    (a, b) =>
      Math.abs(b.correlation) - Math.abs(a.correlation) ||
      a.key.localeCompare(b.key),
  );
}
