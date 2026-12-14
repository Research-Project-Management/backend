import * as crypto from 'node:crypto';
import type { Prisma } from '@prisma/client';
import { strToU8, zipSync } from 'fflate';
import {
  asRunId,
  type MetricMap,
  parseMetricMap,
  parseParamMap,
  type ProtocolStep,
} from '../core/types/experiments.type';
import { buildCapsuleArchiveFileMap } from './domain/capsule-archive.domain';
import {
  buildCapsuleReadme,
  CapsuleManifestBuilder,
  type CapsuleManifest,
  slugifyCapsuleName,
} from './domain/governance.domain';
import type { AshaPrunerConfig, SweepSearchSpace } from './domain/hpo.domain';
import type { SecondaryObjectiveSpec } from './domain/hpo-multiobjective.domain';

export function isJsonRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function extractClaimedCapsuleMetrics(manifest: unknown): MetricMap {
  const manifestObj = isJsonRecord(manifest) ? manifest : {};
  const runObj = isJsonRecord(manifestObj.run) ? manifestObj.run : {};
  const claimedRaw =
    (isJsonRecord(manifestObj.metrics) ? manifestObj.metrics : null) ??
    (isJsonRecord(runObj.summaryMetrics) ? runObj.summaryMetrics : null) ??
    {};
  return parseMetricMap(claimedRaw);
}

export function generateExperimentTokenMaterial(): {
  rawSecret: string;
  prefix: string;
  tokenHash: string;
} {
  const rawSecret = `flx_exp_${crypto.randomBytes(24).toString('hex')}`;
  const prefix = rawSecret.slice(0, 16);
  const tokenHash = crypto.createHash('sha256').update(rawSecret).digest('hex');
  return { rawSecret, prefix, tokenHash };
}

export function serializeAttestationReport(report: {
  status: 'verified' | 'failed';
  attestationHash: string;
  checksumsPassed: boolean;
  metricsPassed: boolean;
  maxRelativeDrift: number;
  comparedKeys: readonly string[];
  missingKeys: readonly string[];
  relativeDrifts: Readonly<Record<string, number>>;
  verifierHost: string | null;
  verifiedAt: string;
}): Prisma.InputJsonObject {
  return {
    status: report.status,
    attestationHash: report.attestationHash,
    checksumsPassed: report.checksumsPassed,
    metricsPassed: report.metricsPassed,
    maxRelativeDrift: report.maxRelativeDrift,
    comparedKeys: [...report.comparedKeys],
    missingKeys: [...report.missingKeys],
    relativeDrifts: { ...report.relativeDrifts },
    verifierHost: report.verifierHost,
    verifiedAt: report.verifiedAt,
  };
}

export function serializeProtocolSteps(
  steps: readonly ProtocolStep[],
): Prisma.InputJsonValue {
  return steps.map((s) => ({
    stepNumber: s.stepNumber,
    title: s.title,
    duration: s.duration ?? null,
    commandOrAction: s.commandOrAction,
    expectedOutput: s.expectedOutput ?? null,
    isVerified: s.isVerified,
  }));
}

export function serializeSearchSpace(
  space: SweepSearchSpace,
): Prisma.InputJsonObject {
  const out: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, spec] of Object.entries(space)) {
    if (spec.type === 'float') {
      out[key] = {
        type: 'float',
        min: spec.min,
        max: spec.max,
        log: Boolean(spec.log),
      };
    } else if (spec.type === 'int') {
      out[key] = {
        type: 'int',
        min: spec.min,
        max: spec.max,
        step: spec.step ?? 1,
      };
    } else {
      out[key] = { type: 'categorical', choices: [...spec.choices] };
    }
  }
  return out;
}

export function serializePrunerConfig(
  cfg: AshaPrunerConfig,
): Prisma.InputJsonObject {
  return {
    enabled: cfg.enabled,
    minResource: cfg.minResource,
    reductionFactor: cfg.reductionFactor,
    ...(cfg.maxResource !== undefined ? { maxResource: cfg.maxResource } : {}),
  };
}

export function serializeSecondaryObjectives(
  specs: readonly SecondaryObjectiveSpec[],
): Prisma.InputJsonValue {
  return specs.map((s) => ({
    key: s.key,
    direction: s.direction,
    ...(s.weight !== undefined ? { weight: s.weight } : {}),
  }));
}

export function buildCapsuleManifestFromRun(params: {
  run: {
    id: string;
    name: string;
    status: string;
    hyperparameters: unknown;
    summaryMetrics: unknown;
    gitBranch: string | null;
    gitCommit: string | null;
    artifacts: ReadonlyArray<{
      role: string;
      artifact: {
        id: string;
        kind: string;
        name: string;
        version: string;
        sha256: string | null;
      };
    }>;
  };
  environment: {
    baseImage?: string;
    dockerDigest?: string;
    pythonVersion?: string;
    cudaVersion?: string;
  };
  flags: {
    hasReproCommand: boolean;
    hasEnvLock: boolean;
    hasVerifiedProtocol: boolean;
  };
}): CapsuleManifest {
  return new CapsuleManifestBuilder()
    .withRun({
      id: asRunId(params.run.id),
      name: params.run.name,
      status: params.run.status,
      hyperparameters: parseParamMap(params.run.hyperparameters),
      summaryMetrics: parseMetricMap(params.run.summaryMetrics),
    })
    .withCode({
      gitBranch: params.run.gitBranch,
      gitCommit: params.run.gitCommit,
    })
    .withEnvironment(params.environment)
    .withArtifacts(
      params.run.artifacts.map((link) => ({
        id: link.artifact.id,
        kind: link.artifact.kind,
        name: link.artifact.name,
        version: link.artifact.version,
        role: link.role,
        sha256: link.artifact.sha256,
      })),
    )
    .withRubricFlags(params.flags)
    .build();
}

export function serializeCapsuleManifest(
  m: CapsuleManifest,
): Prisma.InputJsonObject {
  return {
    schemaVersion: m.schemaVersion,
    generatedAt: m.generatedAt,
    run: {
      id: m.run.id,
      name: m.run.name,
      status: m.run.status,
      hyperparameters: m.run.hyperparameters,
      summaryMetrics: m.run.summaryMetrics,
    },
    code: { gitBranch: m.code.gitBranch, gitCommit: m.code.gitCommit },
    environment: {
      baseImage: m.environment.baseImage,
      dockerDigest: m.environment.dockerDigest,
      pythonVersion: m.environment.pythonVersion,
      cudaVersion: m.environment.cudaVersion,
    },
    artifacts: m.artifacts.map((a) => ({
      id: a.id,
      kind: a.kind,
      name: a.name,
      version: a.version,
      role: a.role,
      sha256: a.sha256,
    })),
    completeness: {
      score: m.completeness.score,
      ...(m.completeness.functionalScore !== undefined
        ? { functionalScore: m.completeness.functionalScore }
        : {}),
      ...(m.completeness.reusableScore !== undefined
        ? { reusableScore: m.completeness.reusableScore }
        : {}),
      ...(m.completeness.badges ? { badges: [...m.completeness.badges] } : {}),
      missing: [...m.completeness.missing],
      ...(m.completeness.reusableMissing
        ? { reusableMissing: [...m.completeness.reusableMissing] }
        : {}),
    },
  };
}

function parseStoredManifest(
  raw: unknown,
  fallback: CapsuleManifest,
): CapsuleManifest {
  if (!isJsonRecord(raw)) return fallback;
  const runObj = isJsonRecord(raw.run) ? raw.run : {};
  const codeObj = isJsonRecord(raw.code) ? raw.code : {};
  const envObj = isJsonRecord(raw.environment) ? raw.environment : {};
  const compObj = isJsonRecord(raw.completeness) ? raw.completeness : {};
  const artifacts = Array.isArray(raw.artifacts)
    ? raw.artifacts.filter(isJsonRecord).map((a) => ({
        id: typeof a.id === 'string' ? a.id : '',
        kind: typeof a.kind === 'string' ? a.kind : 'checkpoint',
        name: typeof a.name === 'string' ? a.name : 'artifact',
        version: typeof a.version === 'string' ? a.version : 'v1',
        role: typeof a.role === 'string' ? a.role : 'output',
        sha256: typeof a.sha256 === 'string' ? a.sha256 : null,
      }))
    : [];
  return {
    schemaVersion: '1.0',
    generatedAt:
      typeof raw.generatedAt === 'string'
        ? raw.generatedAt
        : fallback.generatedAt,
    run: {
      id: typeof runObj.id === 'string' ? asRunId(runObj.id) : fallback.run.id,
      name: typeof runObj.name === 'string' ? runObj.name : fallback.run.name,
      status:
        typeof runObj.status === 'string' ? runObj.status : fallback.run.status,
      hyperparameters: parseParamMap(runObj.hyperparameters),
      summaryMetrics: parseMetricMap(runObj.summaryMetrics),
    },
    code: {
      gitBranch:
        typeof codeObj.gitBranch === 'string'
          ? codeObj.gitBranch
          : fallback.code.gitBranch,
      gitCommit:
        typeof codeObj.gitCommit === 'string'
          ? codeObj.gitCommit
          : fallback.code.gitCommit,
    },
    environment: {
      baseImage:
        typeof envObj.baseImage === 'string'
          ? envObj.baseImage
          : fallback.environment.baseImage,
      dockerDigest:
        typeof envObj.dockerDigest === 'string'
          ? envObj.dockerDigest
          : fallback.environment.dockerDigest,
      pythonVersion:
        typeof envObj.pythonVersion === 'string'
          ? envObj.pythonVersion
          : fallback.environment.pythonVersion,
      cudaVersion:
        typeof envObj.cudaVersion === 'string'
          ? envObj.cudaVersion
          : fallback.environment.cudaVersion,
    },
    artifacts,
    completeness: {
      score:
        typeof compObj.score === 'number'
          ? compObj.score
          : fallback.completeness.score,
      ...(typeof compObj.functionalScore === 'number'
        ? { functionalScore: compObj.functionalScore }
        : {}),
      ...(typeof compObj.reusableScore === 'number'
        ? { reusableScore: compObj.reusableScore }
        : {}),
      ...(Array.isArray(compObj.badges)
        ? {
            badges: compObj.badges.filter(
              (b): b is 'artifacts_functional' | 'artifacts_reusable' =>
                b === 'artifacts_functional' || b === 'artifacts_reusable',
            ),
          }
        : {}),
      missing: Array.isArray(compObj.missing)
        ? compObj.missing.filter((m): m is string => typeof m === 'string')
        : fallback.completeness.missing,
      ...(Array.isArray(compObj.reusableMissing)
        ? {
            reusableMissing: compObj.reusableMissing.filter(
              (m): m is string => typeof m === 'string',
            ),
          }
        : {}),
    },
  };
}

function resolveCapsuleIsoTimestamp(
  createdAt: Date | string | null | undefined,
): string {
  if (createdAt instanceof Date) return createdAt.toISOString();
  if (typeof createdAt === 'string' && createdAt.trim()) return createdAt;
  return new Date().toISOString();
}

export function buildCapsulePreviewFileMap(capsule: {
  runId: string;
  name: string;
  gitCommit: string | null;
  baseImage: string | null;
  dockerDigest: string | null;
  pythonVersion: string | null;
  cudaVersion: string | null;
  reproCommand: string | null;
  gitDiffPatch: string | null;
  envLockText: string | null;
  manifest: unknown;
  createdAt?: Date | string | null;
}): Record<string, string> {
  const filenameSlug = slugifyCapsuleName(capsule.name);
  const readmeMarkdown = buildCapsuleReadme({
    name: capsule.name,
    gitCommit: capsule.gitCommit,
    baseImage: capsule.baseImage,
    pythonVersion: capsule.pythonVersion,
    cudaVersion: capsule.cudaVersion,
    dockerDigest: capsule.dockerDigest,
    manifest: capsule.manifest,
  });

  const manifestRaw = parseStoredManifest(capsule.manifest, {
    schemaVersion: '1.0',
    generatedAt: resolveCapsuleIsoTimestamp(capsule.createdAt),
    run: {
      id: asRunId(capsule.runId),
      name: capsule.name,
      status: 'completed',
      hyperparameters: {},
      summaryMetrics: {},
    },
    code: { gitBranch: null, gitCommit: capsule.gitCommit },
    environment: {
      baseImage: capsule.baseImage,
      dockerDigest: capsule.dockerDigest,
      pythonVersion: capsule.pythonVersion,
      cudaVersion: capsule.cudaVersion,
    },
    artifacts: [],
    completeness: { score: 0, missing: [] },
  });

  const prefixed = buildCapsuleArchiveFileMap({
    capsuleName: capsule.name,
    filenameSlug,
    manifest: manifestRaw,
    readmeMarkdown,
    reproCommand: capsule.reproCommand,
    gitDiffPatch: capsule.gitDiffPatch,
    envLockText: capsule.envLockText,
  });

  const clean: Record<string, string> = {};
  const prefix = `${filenameSlug}/`;
  for (const [k, content] of Object.entries(prefixed)) {
    clean[k.startsWith(prefix) ? k.slice(prefix.length) : k] = content;
  }
  return clean;
}

export function buildCapsuleZipPayload(capsule: {
  runId: string;
  name: string;
  gitCommit: string | null;
  baseImage: string | null;
  dockerDigest: string | null;
  pythonVersion: string | null;
  cudaVersion: string | null;
  reproCommand: string | null;
  gitDiffPatch: string | null;
  envLockText: string | null;
  manifest: unknown;
  createdAt?: Date | string | null;
}): { filename: string; buffer: Buffer } {
  const filenameSlug = slugifyCapsuleName(capsule.name);
  const readmeMarkdown = buildCapsuleReadme({
    name: capsule.name,
    gitCommit: capsule.gitCommit,
    baseImage: capsule.baseImage,
    pythonVersion: capsule.pythonVersion,
    cudaVersion: capsule.cudaVersion,
    dockerDigest: capsule.dockerDigest,
    manifest: capsule.manifest,
  });

  const manifestRaw = parseStoredManifest(capsule.manifest, {
    schemaVersion: '1.0',
    generatedAt: resolveCapsuleIsoTimestamp(capsule.createdAt),
    run: {
      id: asRunId(capsule.runId),
      name: capsule.name,
      status: 'completed',
      hyperparameters: {},
      summaryMetrics: {},
    },
    code: { gitBranch: null, gitCommit: capsule.gitCommit },
    environment: {
      baseImage: capsule.baseImage,
      dockerDigest: capsule.dockerDigest,
      pythonVersion: capsule.pythonVersion,
      cudaVersion: capsule.cudaVersion,
    },
    artifacts: [],
    completeness: { score: 0, missing: [] },
  });

  const fileMap = buildCapsuleArchiveFileMap({
    capsuleName: capsule.name,
    filenameSlug,
    manifest: manifestRaw,
    readmeMarkdown,
    reproCommand: capsule.reproCommand,
    gitDiffPatch: capsule.gitDiffPatch,
    envLockText: capsule.envLockText,
  });

  const binaryTree: Record<string, Uint8Array> = {};
  for (const [pathKey, content] of Object.entries(fileMap)) {
    binaryTree[pathKey] = strToU8(content);
  }

  return {
    filename: `${filenameSlug}-capsule.zip`,
    buffer: Buffer.from(zipSync(binaryTree, { level: 6 })),
  };
}
