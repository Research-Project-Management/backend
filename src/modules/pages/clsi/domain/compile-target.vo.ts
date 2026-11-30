/**
 * modules/pages/clsi/domain/compile-target.vo.ts
 * Pure Value Object normalizing (mainFile, engine, draft) into deterministic
 * multi-target build slots, artifact filenames, and cache/lock group identities.
 */

import { SafePath } from './path.policy';

export type NormalizedCompileEngine =
  | 'pdflatex'
  | 'xelatex'
  | 'lualatex'
  | 'latex'
  | 'auto';

export interface CompileTargetInput {
  readonly mainFile?: string;
  readonly engine?: string;
  readonly draft?: boolean;
}

function fnv1aHex6(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0').slice(0, 6);
}

function normalizeEngineName(raw?: string): NormalizedCompileEngine {
  const lower = (raw || 'auto').trim().toLowerCase();
  if (
    lower === 'pdflatex' ||
    lower === 'xelatex' ||
    lower === 'lualatex' ||
    lower === 'latex'
  ) {
    return lower;
  }
  return 'auto';
}

export class CompileTargetKey {
  public readonly mainFile: string;
  public readonly engine: NormalizedCompileEngine;
  public readonly draft: boolean;
  public readonly slot: string;
  public readonly isDefaultSlot: boolean;
  public readonly jobname: string;
  public readonly pdfFilename: string;
  public readonly logFilename: string;
  public readonly blgFilename: string;
  public readonly synctexGzFilename: string;
  public readonly synctexPlainFilename: string;
  public readonly buildStateFilename: string;
  public readonly latexmkrcFilename: string;

  private constructor(
    mainFile: string,
    engine: NormalizedCompileEngine,
    draft: boolean,
  ) {
    this.mainFile = mainFile;
    this.engine = engine;
    this.draft = draft;
    this.slot = CompileTargetKey.sanitizeSlot(mainFile, draft);
    this.isDefaultSlot = this.slot === 'default';
    this.jobname =
      this.slot === 'default'
        ? 'output'
        : this.slot === 'default-draft'
          ? 'output-draft'
          : `output-${this.slot}`;
    this.pdfFilename = `${this.jobname}.pdf`;
    this.logFilename = `${this.jobname}.log`;
    this.blgFilename = `${this.jobname}.blg`;
    this.synctexGzFilename = `${this.jobname}.synctex.gz`;
    this.synctexPlainFilename = `${this.jobname}.synctex`;
    this.buildStateFilename = this.isDefaultSlot
      ? '.clsi-build-state.json'
      : `.clsi-build-state.${this.slot}.json`;
    this.latexmkrcFilename = this.isDefaultSlot
      ? '.latexmkrc'
      : `.latexmkrc.${this.slot}`;
  }

  public static from(input?: CompileTargetInput): CompileTargetKey {
    const mainFile = this.normalizeMainFile(input?.mainFile);
    const engine = normalizeEngineName(input?.engine);
    const draft = Boolean(input?.draft);
    return new CompileTargetKey(mainFile, engine, draft);
  }

  public static normalizeMainFile(raw?: string): string {
    const cleaned = SafePath.normalizeRelPath(raw || 'main.tex');
    if (!cleaned || !SafePath.isSafeCompileEntryPath(cleaned)) {
      return 'main.tex';
    }
    return cleaned.toLowerCase().endsWith('.tex') ? cleaned : `${cleaned}.tex`;
  }

  public static sanitizeSlot(rawMainFile?: string, draft = false): string {
    const normalized = this.normalizeMainFile(rawMainFile);
    if (normalized === 'main.tex') {
      return draft ? 'default-draft' : 'default';
    }
    const withoutExt = normalized.replace(/\.tex$/i, '');
    const isSimpleRootSlug =
      /^[a-z0-9_-]{1,32}$/.test(withoutExt) && withoutExt !== 'default';
    const baseSlug = isSimpleRootSlug
      ? withoutExt
      : `${withoutExt
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '_')
          .replace(/^_+|_+$/g, '')
          .slice(0, 24) || 'target'}_${fnv1aHex6(normalized)}`;
    return draft ? `${baseSlug}-draft` : baseSlug;
  }

  public static candidatesForMainFile(
    mainFile?: string,
  ): [CompileTargetKey, CompileTargetKey] {
    return [
      this.from({ mainFile, draft: false }),
      this.from({ mainFile, draft: true }),
    ];
  }

  public static isInternalStateFile(entryName: string): boolean {
    return (
      entryName === '.project-lock' ||
      entryName === '.clsi-manifest.json' ||
      entryName === '.clsi-build-state.json' ||
      (entryName.startsWith('.clsi-build-state.') &&
        entryName.endsWith('.json')) ||
      entryName === '.latexmkrc' ||
      entryName.startsWith('.latexmkrc.')
    );
  }

  public static belongsToOtherTarget(
    fileName: string,
    current: CompileTargetKey,
  ): boolean {
    const lower = fileName.toLowerCase();
    const curPrefix = `${current.jobname.toLowerCase()}.`;
    if (lower.startsWith(curPrefix)) return false;
    if (lower.startsWith('output.')) return !current.isDefaultSlot;
    if (lower.startsWith('output-') && !lower.startsWith('output-figure')) {
      return true;
    }
    return false;
  }

  public compileGroupKey(workspaceId: string): string {
    return this.mainFile === 'main.tex'
      ? workspaceId
      : `${workspaceId}::${this.mainFile}`;
  }

  public cacheIdentity(params: {
    spaceId: string;
    scratchWorkspaceId: string;
    fingerprint: string;
    texLiveVersion: string;
    syntaxOnly?: boolean;
    stopOnFirstError?: boolean;
  }): string {
    return [
      params.spaceId,
      params.scratchWorkspaceId,
      params.fingerprint,
      this.mainFile,
      this.slot,
      this.engine,
      params.texLiveVersion,
      this.draft,
      params.syntaxOnly ?? false,
      params.stopOnFirstError ?? false,
    ].join('|');
  }
}
