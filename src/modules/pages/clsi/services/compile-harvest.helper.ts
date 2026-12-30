/**
 * modules/pages/clsi/services/compile-harvest.helper.ts
 * Input preparation, result builders, and bounded artifact/log harvesting for CompileService.
 */

import * as path from 'path';
import { BadRequestException } from '@nestjs/common';
import {
  BibLogInput,
  BuildStateRecord,
  CompileLogMeta,
  CompileOutcome,
  CompileValidationIssue,
  CompilerDiagnostic,
  DiagnosticsSummary,
  DiscoveredOutputFile,
  WorkspaceFile,
} from '../domain/ports';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { OutputFileFinder } from '../adapters/scratch-disk.adapter';
import {
  assertSafeWorkspacePath,
  readSafeWorkspaceFile,
} from '../adapters/workspace-path.guard';
import {
  EngineDetectionResult,
  SupportedEngine,
  TexEngineDetector,
} from '../domain/compile.policy';
import { CompileLogParser } from '../domain/log-parser/tex-log.parser';
import { SafePath } from '../domain/path.policy';
import {
  MAX_BIB_LOG_BYTES,
  MAX_PARSE_LOG_BYTES,
  boundInlineLogText,
  readBoundedLogFile,
} from '../utils/bounded-log.util';

export type { BuildStateRecord };

export interface CompilePipelineRequest {
  spaceId?: string;
  mainFile?: string;
  engine?: string;
  texLiveVersion?: string;
  draft?: boolean;
  syntaxOnly?: boolean;
  force?: boolean;
  stopOnFirstError?: boolean;
  timeoutMs?: number;
  source?: string;
  files?: Record<string, string | Buffer>;
  fileHashes?: Record<string, string>;
  signal?: AbortSignal;
  onLogChunk?: (chunk: string) => void;
}

export interface PreparedCompileInputs {
  spaceId: string;
  mainFile: string;
  mainSource: string;
  resolvedEngine: SupportedEngine;
  engineDetect: EngineDetectionResult;
  target: CompileTargetKey;
  shellEscapeAdvisories: string[];
  workspaceFiles: WorkspaceFile[];
  inputFiles: string[];
}

export function prepareCompilePipelineInputs(
  dto: CompilePipelineRequest,
): PreparedCompileInputs {
  const spaceId = dto.spaceId || 'default-space';
  const cleanRelPath = SafePath.normalizeRelPath;

  let mainFile = dto.mainFile ? cleanRelPath(dto.mainFile) : '';
  if (mainFile && !SafePath.isSafeCompileEntryPath(mainFile)) {
    throw new BadRequestException(
      `Invalid or unsafe mainFile path: "${dto.mainFile}"`,
    );
  }

  if (!mainFile && dto.files) {
    const textFiles: Record<string, string> = {};
    for (const [k, v] of Object.entries(dto.files)) {
      if (typeof v === 'string') textFiles[k] = v;
    }
    mainFile = TexEngineDetector.detectMainFile(textFiles) || 'main.tex';
  } else if (!mainFile) {
    mainFile = 'main.tex';
  }

  mainFile = CompileTargetKey.normalizeMainFile(mainFile);

  const rawMain =
    dto.source ||
    (dto.files
      ? (dto.files[mainFile] ?? dto.files[`/${mainFile}`])
      : undefined) ||
    '';
  const mainSource = Buffer.isBuffer(rawMain)
    ? rawMain.toString('utf8')
    : rawMain;

  const engineDetect = TexEngineDetector.detect(mainSource, dto.engine);
  const resolvedEngine = engineDetect.engine;
  const shellEscapeAdvisories = engineDetect.shellEscapeAdvisories || [];

  if (!dto.mainFile && engineDetect.mainFileHint) {
    const hinted = cleanRelPath(engineDetect.mainFileHint);
    if (SafePath.isSafeCompileEntryPath(hinted)) {
      mainFile = CompileTargetKey.normalizeMainFile(hinted);
    }
  }

  const target = CompileTargetKey.from({
    mainFile,
    engine: resolvedEngine,
    draft: dto.draft,
  });

  const knownHashes = dto.fileHashes;
  const mainKnownHash =
    !dto.source || (dto.files && dto.files[mainFile] === mainSource)
      ? knownHashes?.[mainFile]
      : undefined;
  const workspaceFiles: WorkspaceFile[] = mainSource
    ? [
        {
          path: mainFile,
          content: mainSource,
          ...(mainKnownHash ? { hash: mainKnownHash } : {}),
        },
      ]
    : [];
  if (dto.files) {
    for (const [filePath, content] of Object.entries(dto.files)) {
      const cleanPath = cleanRelPath(filePath);
      const base = path.posix
        .basename(cleanPath.replace(/\\/g, '/'))
        .toLowerCase();
      if (
        cleanPath === mainFile ||
        base === 'latexmkrc' ||
        base === '.latexmkrc'
      ) {
        continue;
      }
      const fileHash = knownHashes?.[cleanPath] ?? knownHashes?.[filePath];
      workspaceFiles.push({
        path: cleanPath,
        content,
        ...(fileHash ? { hash: fileHash } : {}),
      });
    }
  }

  return {
    spaceId,
    mainFile,
    mainSource,
    resolvedEngine,
    engineDetect,
    target,
    shellEscapeAdvisories,
    workspaceFiles,
    inputFiles: workspaceFiles.map((f) => f.path),
  };
}

interface CompilePipelineSharedFields {
  outcome?: CompileOutcome;
  synctex?: string;
  logs: string;
  logMeta?: CompileLogMeta;
  diagnostics?: CompilerDiagnostic[];
  diagnosticsSummary?: DiagnosticsSummary;
  outputFiles?: DiscoveredOutputFile[];
  validationIssues?: CompileValidationIssue[];
  durationMs: number;
  timedOut?: boolean;
}

export type CompilePipelineResult =
  | (CompilePipelineSharedFields & {
      success: true;
      status: 'success';
      pdf: string;
      pdfArtifactUrl?: string;
      synctexArtifactUrl?: string;
      synctexAvailable?: boolean;
      pdfSizeBytes?: number;
    })
  | (CompilePipelineSharedFields & {
      success: false;
      status: 'failure';
      error: string;
      pdf?: string;
      pdfArtifactUrl?: string;
      synctexArtifactUrl?: string;
      synctexAvailable?: boolean;
      pdfSizeBytes?: number;
    });

export const CompileResults = {
  success(params: {
    pdf: string;
    synctex?: string;
    logs: string;
    logMeta?: CompileLogMeta;
    diagnostics?: CompilerDiagnostic[];
    diagnosticsSummary?: DiagnosticsSummary;
    outputFiles?: DiscoveredOutputFile[];
    durationMs: number;
  }): CompilePipelineResult {
    return {
      success: true,
      status: 'success',
      outcome: 'success',
      pdf: params.pdf,
      synctex: params.synctex || undefined,
      logs: params.logs,
      logMeta: params.logMeta,
      diagnostics: params.diagnostics?.length ? params.diagnostics : undefined,
      diagnosticsSummary: params.diagnosticsSummary,
      outputFiles: params.outputFiles,
      durationMs: params.durationMs,
    };
  },

  failure(params: {
    outcome: CompileOutcome;
    error: string;
    logs: string;
    durationMs: number;
    pdf?: string;
    synctex?: string;
    pdfArtifactUrl?: string;
    synctexArtifactUrl?: string;
    logMeta?: CompileLogMeta;
    diagnostics?: CompilerDiagnostic[];
    diagnosticsSummary?: DiagnosticsSummary;
    outputFiles?: DiscoveredOutputFile[];
    validationIssues?: CompileValidationIssue[];
    timedOut?: boolean;
  }): CompilePipelineResult {
    return {
      success: false,
      status: 'failure',
      outcome: params.outcome,
      error: params.error,
      logs: params.logs,
      durationMs: params.durationMs,
      ...(params.pdf ? { pdf: params.pdf } : {}),
      ...(params.pdfArtifactUrl
        ? { pdfArtifactUrl: params.pdfArtifactUrl }
        : {}),
      ...(params.synctexArtifactUrl
        ? { synctexArtifactUrl: params.synctexArtifactUrl }
        : {}),
      ...(params.synctex ? { synctex: params.synctex } : {}),
      ...(params.logMeta ? { logMeta: params.logMeta } : {}),
      ...(params.diagnostics !== undefined
        ? { diagnostics: params.diagnostics }
        : {}),
      ...(params.diagnosticsSummary
        ? { diagnosticsSummary: params.diagnosticsSummary }
        : {}),
      ...(params.outputFiles ? { outputFiles: params.outputFiles } : {}),
      ...(params.validationIssues
        ? { validationIssues: params.validationIssues }
        : {}),
      ...(params.timedOut !== undefined ? { timedOut: params.timedOut } : {}),
    };
  },

  terminated(durationMs: number): CompilePipelineResult {
    return CompileResults.failure({
      outcome: 'terminated',
      error: 'Compilation superseded or cancelled',
      logs: '',
      durationMs,
    });
  },
};

async function readSafeBoundedLog(
  scratchDir: string,
  relName: string,
  maxBytes: number,
  tailBytes: number,
): Promise<{ content: string; sizeBytes: number } | null> {
  try {
    const safePath = await assertSafeWorkspacePath(scratchDir, relName);
    const bounded = await readBoundedLogFile(safePath, maxBytes, tailBytes);
    return bounded && bounded.sizeBytes > 0 ? bounded : null;
  } catch (_err) {
    // Missing or unsafe log file is treated as absent
    return null;
  }
}

export async function harvestTargetCompileArtifacts(params: {
  scratchDir: string;
  target: CompileTargetKey;
  inputFiles: string[];
  outputFileFinder: OutputFileFinder;
  logParser: CompileLogParser;
  stopOnFirstError?: boolean;
  fallbackLogs?: string;
  shellEscapeAdvisories?: string[];
}) {
  const {
    scratchDir,
    target,
    inputFiles,
    outputFileFinder,
    logParser,
    stopOnFirstError = false,
    fallbackLogs = '',
    shellEscapeAdvisories = [],
  } = params;

  const discoveredFiles = await outputFileFinder.find(
    scratchDir,
    inputFiles,
    target,
  );
  const pdfBuffer = await readSafeWorkspaceFile(scratchDir, target.pdfFilename);
  const pdfBase64 = pdfBuffer ? pdfBuffer.toString('base64') : '';

  const boundedTex = await readSafeBoundedLog(
    scratchDir,
    target.logFilename,
    MAX_PARSE_LOG_BYTES,
    256 * 1024,
  );
  const parseTexLog = boundedTex ? boundedTex.content : fallbackLogs;
  const rawLogSizeBytes = boundedTex
    ? boundedTex.sizeBytes
    : Buffer.byteLength(fallbackLogs, 'utf8');

  const blgNames = new Set<string>([target.blgFilename]);
  for (const file of discoveredFiles) {
    if (
      file.path.toLowerCase().endsWith('.blg') &&
      !CompileTargetKey.belongsToOtherTarget(
        path.posix.basename(file.path),
        target,
      )
    ) {
      blgNames.add(file.path);
    }
  }

  const bibLogs: BibLogInput[] = [];
  for (const blgName of blgNames) {
    const boundedBib = await readSafeBoundedLog(
      scratchDir,
      blgName,
      MAX_BIB_LOG_BYTES,
      64 * 1024,
    );
    if (boundedBib?.content) {
      bibLogs.push({ filename: blgName, content: boundedBib.content });
    }
  }

  const synctexBuffer =
    (await readSafeWorkspaceFile(scratchDir, target.synctexGzFilename)) ??
    (await readSafeWorkspaceFile(scratchDir, target.synctexPlainFilename));
  const synctexBase64 = synctexBuffer ? synctexBuffer.toString('base64') : '';

  const parseResult = logParser.parseWithSummary(parseTexLog, target.mainFile, {
    bibLogs,
    stopOnFirstError,
  });
  const diagnostics = [...parseResult.diagnostics];
  for (const adv of shellEscapeAdvisories) {
    diagnostics.push({
      file: target.mainFile,
      line: null,
      message: `Document references '${adv}' which historically required shell-escape. Shell-escape is strictly disabled in the Flux isolated compile sandbox for security. If compiling fails, consider native LaTeX alternatives (e.g. listings package instead of minted).`,
      severity: 'info',
      source: 'system',
      code: 'SHELL_ESCAPE_ADVISORY',
    });
  }

  const inlineBounded = boundInlineLogText(parseTexLog, rawLogSizeBytes);
  const logMeta: CompileLogMeta = {
    sizeBytes: inlineBounded.sizeBytes,
    truncated: inlineBounded.truncated,
    ...(bibLogs.length > 0
      ? { bibLogFiles: bibLogs.map((b) => b.filename) }
      : {}),
  };
  return {
    pdfBase64,
    synctexBase64,
    logs: inlineBounded.text,
    logMeta,
    diagnostics,
    summary: parseResult.summary,
    discoveredFiles,
  };
}

export function enrichUnreachableRemoteFailure(params: {
  pipelineResult: CompilePipelineResult;
  mainFile: string;
  remoteUrl: string | null;
}): CompilePipelineResult {
  const { pipelineResult, remoteUrl } = params;
  if (
    pipelineResult.success ||
    (pipelineResult.outcome !== 'clsi-unavailable' &&
      !pipelineResult.error.includes('No supported TeX engine'))
  ) {
    return pipelineResult;
  }
  const detailedError = `Remote CLSI service at ${remoteUrl} is unreachable (ensure the flux_clsi container is running) and no local TeX Live engine is installed.`;
  return {
    ...pipelineResult,
    outcome: 'clsi-unavailable',
    error: detailedError,
    logs: `${detailedError}\n\n${pipelineResult.logs || ''}`.trim(),
    diagnostics: [],
  };
}
