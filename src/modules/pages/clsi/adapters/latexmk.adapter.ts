/**
 * modules/pages/clsi/adapters/latexmk.adapter.ts
 * Sandbox-enforced LaTeX compilation engine (`LatexmkEngine`).
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { BadRequestException } from '@nestjs/common';
import {
  EngineRunOptions,
  EngineRunResult,
  ISandboxRunner,
} from '../domain/ports';
import { SandboxPolicyViolationException } from '../domain/errors';
import { SafePath } from '../domain/path.policy';

export function assertSafeMainFile(mainFile: string): string {
  const clean = SafePath.normalizeRelPath(mainFile);
  if (!SafePath.isSafeCompileEntryPath(clean)) {
    throw new BadRequestException(
      `Invalid or unsafe mainFile path: "${mainFile}"`,
    );
  }
  return clean;
}

export class LatexmkEngine {
  readonly name = 'latexmk';
  private availableCache: { value: boolean; checkedAt: number } | null = null;
  private static readonly NEGATIVE_PROBE_TTL_MS = 30_000;

  constructor(
    private readonly runner: ISandboxRunner,
    private readonly binaryPath: string = 'latexmk',
    private readonly defaultCompiler:
      'pdflatex' | 'xelatex' | 'lualatex' = 'pdflatex',
  ) {}

  public async isAvailable(): Promise<boolean> {
    if (this.availableCache) {
      if (this.availableCache.value) return true;
      if (
        Date.now() - this.availableCache.checkedAt <
        LatexmkEngine.NEGATIVE_PROBE_TTL_MS
      ) {
        return false;
      }
    }
    try {
      const result = await this.runner.run(this.binaryPath, ['-v'], {
        cwd: process.cwd(),
        timeoutMs: 5000,
      });
      const ok = result.exitCode === 0;
      this.availableCache = { value: ok, checkedAt: Date.now() };
      return ok;
    } catch (_err) {
      this.availableCache = { value: false, checkedAt: Date.now() };
      return false;
    }
  }

  private async fileExists(filePath: string): Promise<boolean> {
    return fs.access(filePath).then(
      () => true,
      () => false,
    );
  }

  public async compile(
    options: EngineRunOptions,
    compilerOverride?: 'pdflatex' | 'xelatex' | 'lualatex',
  ): Promise<EngineRunResult> {
    if (options.shellEscape) {
      throw new SandboxPolicyViolationException(
        'Shell escape is strictly disabled in compilation sandbox.',
      );
    }

    const safeMainFile = assertSafeMainFile(options.mainFile);
    const normalizedOptions: EngineRunOptions = {
      ...options,
      compilerOverride: compilerOverride ?? options.compilerOverride,
    };

    return this.executeLatexmk(normalizedOptions, safeMainFile);
  }

  private async executeLatexmk(
    options: EngineRunOptions,
    safeMainFile: string,
  ): Promise<EngineRunResult> {
    const startTime = Date.now();
    const compiler = options.compilerOverride || this.defaultCompiler;
    const jobname = options.jobname || 'output';

    let compilerFlag = '-pdf';
    if (compiler === 'xelatex') {
      compilerFlag = '-pdfxe';
    } else if (compiler === 'lualatex') {
      compilerFlag = '-pdflua';
    }

    const isLinuxContainer = this.runner.name === 'docker-sandbox';
    let customLatexmkrc: string | null = null;
    if (
      options.latexmkrcFile &&
      (await this.fileExists(path.join(options.cwd, options.latexmkrcFile)))
    ) {
      if (isLinuxContainer || options.latexmkrcFile !== '.latexmkrc') {
        customLatexmkrc = options.latexmkrcFile;
      }
    } else if (isLinuxContainer) {
      if (await this.fileExists(path.join(options.cwd, 'latexmkrc'))) {
        customLatexmkrc = 'latexmkrc';
      } else if (await this.fileExists(path.join(options.cwd, '.latexmkrc'))) {
        customLatexmkrc = '.latexmkrc';
      }
    }

    const args: string[] = [
      compilerFlag,
      '-cd',
      `-jobname=${jobname}`,
      '-synctex=1',
      '-file-line-error',
      '-no-shell-escape',
      ...(customLatexmkrc ? ['-r', customLatexmkrc] : []),
      options.stopOnFirstError ? '-halt-on-error' : '-interaction=batchmode',
      ...(options.stopOnFirstError ? [] : ['-f']),
      ...(options.force ? ['-g'] : []),
      ...(options.syntaxOnly ? ['-draftmode'] : []),
      ...(options.draft && !options.syntaxOnly
        ? ['-usepretex=\\PassOptionsToPackage{draft}{graphicx}']
        : []),
      safeMainFile,
    ];

    const cwdPath = path.resolve(options.cwd);
    const texInputs = isLinuxContainer
      ? `.:/compile//:${options.env?.TEXINPUTS || ''}`
      : process.platform === 'win32'
        ? `.;${cwdPath}\\//;${options.env?.TEXINPUTS || ''}`
        : `.:${cwdPath}//:${options.env?.TEXINPUTS || ''}`;
    const bibInputs = isLinuxContainer
      ? `.:/compile//:${options.env?.BIBINPUTS || ''}`
      : process.platform === 'win32'
        ? `.;${cwdPath}\\//;${options.env?.BIBINPUTS || ''}`
        : `.:${cwdPath}//:${options.env?.BIBINPUTS || ''}`;

    const envWithInputs = {
      ...(options.env || {}),
      TEXINPUTS: texInputs,
      BIBINPUTS: bibInputs,
      BSTINPUTS: bibInputs,
    };

    const execResult = await this.runner.run(this.binaryPath, args, {
      cwd: options.cwd,
      timeoutMs: options.timeoutMs ?? 240000,
      signal: options.signal,
      onLogChunk: options.onLogChunk,
      env: envWithInputs,
      openinAny: 'p',
      texLiveVersion: options.texLiveVersion,
    });

    const durationMs = Date.now() - startTime;
    const aborted = Boolean(
      options.signal?.aborted || (execResult.killed && !execResult.timedOut),
    );
    const interrupted = Boolean(execResult.timedOut || aborted);

    const mainRelDir = path.posix.dirname(safeMainFile);
    if (mainRelDir && mainRelDir !== '.') {
      const mainDir = path.join(options.cwd, mainRelDir);
      const artifactsToPromote = interrupted
        ? [`${jobname}.log`, `${jobname}.blg`]
        : [
            `${jobname}.pdf`,
            `${jobname}.log`,
            `${jobname}.blg`,
            `${jobname}.synctex.gz`,
            `${jobname}.synctex`,
            `${jobname}.bbl`,
            `${jobname}.fls`,
            `${jobname}.aux`,
            `${jobname}.out`,
            `${jobname}.toc`,
          ];
      const mainEntries = await fs.readdir(mainDir).catch(() => null);
      if (mainEntries) {
        for (const entryName of mainEntries) {
          if (
            entryName.toLowerCase().endsWith('.blg') &&
            !artifactsToPromote.includes(entryName)
          ) {
            artifactsToPromote.push(entryName);
          }
        }
      }
      await Promise.all(
        artifactsToPromote.map(async (artifactName) => {
          const rootTarget = path.join(options.cwd, artifactName);
          const nestedSource = path.join(mainDir, artifactName);
          if (
            !(await this.fileExists(rootTarget)) &&
            (await this.fileExists(nestedSource))
          ) {
            await fs.copyFile(nestedSource, rootTarget).catch(() => undefined);
          }
        }),
      );
    }

    if (interrupted) {
      return {
        exitCode: execResult.exitCode,
        stdout: execResult.stdout,
        stderr: execResult.stderr,
        durationMs,
        pdfGenerated: false,
        synctexGenerated: false,
        timedOut: execResult.timedOut,
        aborted,
        killed: execResult.killed,
      };
    }

    const pdfPath = path.join(options.cwd, `${jobname}.pdf`);
    const mainBase = path.parse(safeMainFile).name;
    const altPdfPath = path.join(options.cwd, `${mainBase}.pdf`);
    const synctexGzPath = path.join(options.cwd, `${jobname}.synctex.gz`);
    const synctexPlainPath = path.join(options.cwd, `${jobname}.synctex`);

    const [initialPdfGenerated, altPdfGenerated] = await Promise.all([
      this.fileExists(pdfPath),
      this.fileExists(altPdfPath),
    ]);
    const [synctexGzExists, synctexPlainExists] = await Promise.all([
      this.fileExists(synctexGzPath),
      this.fileExists(synctexPlainPath),
    ]);
    let pdfGenerated = initialPdfGenerated;

    if (!pdfGenerated && altPdfGenerated) {
      pdfGenerated = await fs.copyFile(altPdfPath, pdfPath).then(
        () => true,
        () => false,
      );
    }

    return {
      exitCode: execResult.exitCode,
      stdout: execResult.stdout,
      stderr: execResult.stderr,
      durationMs,
      pdfGenerated,
      synctexGenerated: synctexGzExists || synctexPlainExists,
      timedOut: execResult.timedOut,
      aborted: false,
      killed: execResult.killed,
    };
  }
}
