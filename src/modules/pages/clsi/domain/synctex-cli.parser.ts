/**
 * modules/pages/clsi/domain/synctex-cli.parser.ts
 * Pure domain SyncTeX CLI output parser using GoF Template Method (`parseCliOutputBlocks`)
 * to parse both `synctex view` and `synctex edit` output records without duplicated block scanners.
 */

import { SafePath } from './path.policy';

const SYNCTEX_BEGIN_MARKER = 'SyncTeX result begin';
const SYNCTEX_END_MARKER = 'SyncTeX result end';

export interface SyncTexCliViewRecord {
  page: number;
  h: number;
  v: number;
  width: number;
  height: number;
}

export interface SyncTexCliEditRecord {
  file: string;
  line: number;
  column: number;
}

export function normalizeSyncTexFilePath(
  rawPath: string,
  baseDir?: string,
): string {
  let cleaned = (rawPath || '').trim().replace(/\\/g, '/');
  if (baseDir) {
    const cleanBase = baseDir.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (cleanBase && cleaned.startsWith(`${cleanBase}/`)) {
      cleaned = cleaned.slice(cleanBase.length + 1);
    }
  }
  cleaned = cleaned
    .replace(/^(?:\/?(?:var\/)?tmp\/)?[^/]*clsi-scratch\/[^/]+\//, '')
    .replace(/^\/?compile\//, '');
  return SafePath.normalizeRelPath(cleaned);
}

/**
 * GoF Template Method: extracts `SyncTeX result begin .. SyncTeX result end`, splits
 * `Output:` blocks into key/value maps, and delegates record projection to `mapBlock`.
 */
export function parseCliOutputBlocks<T>(
  cliOutput: string,
  mapBlock: (fields: ReadonlyMap<string, string>) => T | null,
): T[] {
  if (!cliOutput) return [];
  const beginIdx = cliOutput.indexOf(SYNCTEX_BEGIN_MARKER);
  const endIdx = cliOutput.indexOf(SYNCTEX_END_MARKER);
  if (beginIdx === -1 || endIdx === -1 || endIdx <= beginIdx) {
    return [];
  }

  const body = cliOutput
    .slice(beginIdx + SYNCTEX_BEGIN_MARKER.length, endIdx)
    .replace(/\r\n/g, '\n');

  const blocks = body.split(/^Output:/m).slice(1);
  const out: T[] = [];

  for (const block of blocks) {
    const fields = new Map<string, string>();
    for (const rawLine of block.split('\n')) {
      const colonIdx = rawLine.indexOf(':');
      if (colonIdx <= 0) continue;
      fields.set(
        rawLine.slice(0, colonIdx).trim(),
        rawLine.slice(colonIdx + 1).trim(),
      );
    }
    const mapped = mapBlock(fields);
    if (mapped !== null) {
      out.push(mapped);
    }
  }

  return out;
}

export function parseSyncTexViewOutput(
  cliOutput: string,
): SyncTexCliViewRecord[] {
  return parseCliOutputBlocks(cliOutput, (fields) => {
    const page = Number(fields.get('Page'));
    const h = Number(fields.get('h'));
    const v = Number(fields.get('v'));
    const width = Number(fields.get('W'));
    const height = Number(fields.get('H'));
    if (
      Number.isFinite(page) &&
      Number.isFinite(h) &&
      Number.isFinite(v) &&
      Number.isFinite(width) &&
      Number.isFinite(height)
    ) {
      return { page, h, v, width, height };
    }
    return null;
  });
}

export function parseSyncTexEditOutput(
  cliOutput: string,
  baseDir?: string,
): SyncTexCliEditRecord[] {
  return parseCliOutputBlocks(cliOutput, (fields) => {
    const rawInput = fields.get('Input');
    const line = Number(fields.get('Line'));
    const column = fields.has('Column') ? Number(fields.get('Column')) : 0;
    if (rawInput && Number.isFinite(line) && Number.isFinite(column)) {
      return {
        file: normalizeSyncTexFilePath(rawInput, baseDir),
        line,
        column,
      };
    }
    return null;
  });
}
