/**
 * modules/pages/clsi/domain/synctex.parser.ts
 * Pure in-process domain parser decompressing SyncTeX streams via a zero-split
 * O(|S|) line iterator and resolving forward/reverse coordinates through an
 * immutable GoF Flyweight Spatial Index (O(1) / O(log R)).
 */

import * as crypto from 'crypto';
import * as zlib from 'zlib';
import { promisify } from 'util';
import { SyncPoint, ReverseSyncPoint } from './ports';
import { BoundedLruCache } from './lru-cache';
import {
  normalizeSyncTexFilePath,
  parseSyncTexEditOutput,
  parseSyncTexViewOutput,
  type SyncTexCliEditRecord,
  type SyncTexCliViewRecord,
} from './synctex-cli.parser';
import {
  type SyncTexInputFile,
  type SyncTexRecord,
  type SyncTexSpatialIndex,
  buildSortedKeysArray,
  findNearestLineRecord,
  isDigitCode,
  isRecordPrefixCode,
  lowerBoundRecordY,
  parseFastRecordLine,
} from './synctex-spatial.index';

export type {
  SyncTexCliEditRecord,
  SyncTexCliViewRecord,
  SyncTexInputFile,
  SyncTexRecord,
  SyncTexSpatialIndex,
};

const gunzipAsync = promisify(zlib.gunzip);
const MAX_CACHE_ENTRIES = 6;
const MAX_SYNCTEX_DECOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_SYNCTEX_COMPRESSED_BYTES = 15 * 1024 * 1024;

export interface ParsedSyncTexData {
  inputs: SyncTexInputFile[];
  inputsByTag: Map<number, SyncTexInputFile>;
  records: SyncTexRecord[];
  recordsByTag: Map<number, SyncTexRecord[]>;
  recordsByPage: Map<number, SyncTexRecord[]>;
  spatialIndex: SyncTexSpatialIndex;
  unit: number;
}

export class SynctexParser {
  private readonly lruCache = new BoundedLruCache<string, ParsedSyncTexData>(
    MAX_CACHE_ENTRIES,
  );
  private lastRawRef: string | null = null;
  private lastParsedRef: ParsedSyncTexData | null = null;

  public static normalizeSyncTexFilePath(
    rawPath: string,
    baseDir?: string,
  ): string {
    return normalizeSyncTexFilePath(rawPath, baseDir);
  }

  public parseViewOutput(cliOutput: string): SyncTexCliViewRecord[] {
    return parseSyncTexViewOutput(cliOutput);
  }

  public parseEditOutput(
    cliOutput: string,
    baseDir?: string,
  ): SyncTexCliEditRecord[] {
    return parseSyncTexEditOutput(cliOutput, baseDir);
  }

  private getCacheKey(synctexText: string): string {
    const len = synctexText.length;
    if (len > 4096) {
      const step = Math.floor((len - 64) / 15);
      let acc = `${len}`;
      for (let i = 0; i < 16; i++) {
        const offset = Math.min(i * step, len - 64);
        acc += `:${synctexText.slice(offset, offset + 64)}`;
      }
      return crypto.createHash('sha256').update(acc, 'utf8').digest('hex');
    }
    return crypto.createHash('sha256').update(synctexText, 'utf8').digest('hex');
  }

  public async decompress(buffer: Buffer): Promise<string> {
    if (
      !buffer ||
      buffer.length === 0 ||
      buffer.length > MAX_SYNCTEX_COMPRESSED_BYTES
    ) {
      return '';
    }
    const isGzip =
      buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b;
    if (isGzip) {
      const decompressed = await gunzipAsync(buffer, {
        maxOutputLength: MAX_SYNCTEX_DECOMPRESSED_BYTES,
      }).catch(() => null);
      return decompressed ? decompressed.toString('utf8') : '';
    }
    return buffer.length > MAX_SYNCTEX_DECOMPRESSED_BYTES
      ? ''
      : buffer.toString('utf8');
  }

  public parseRecords(synctexText: string): ParsedSyncTexData {
    if (this.lastRawRef === synctexText && this.lastParsedRef) {
      return this.lastParsedRef;
    }
    const cacheKey = this.getCacheKey(synctexText);
    const existing = this.lruCache.get(cacheKey);
    if (existing) {
      this.lastRawRef = synctexText;
      this.lastParsedRef = existing;
      return existing;
    }

    const inputs: SyncTexInputFile[] = [];
    const inputsByTag = new Map<number, SyncTexInputFile>();
    const inputsByNormalizedPath = new Map<string, number>();
    const inputsByBasename = new Map<string, number[]>();
    const records: SyncTexRecord[] = [];
    const containerFallbacks: SyncTexRecord[] = [];
    const recordsByTag = new Map<number, SyncTexRecord[]>();
    const recordsByPage = new Map<number, SyncTexRecord[]>();
    const firstRecordByTagAndLine = new Map<number, Map<number, SyncTexRecord>>();
    const firstRecordByLine = new Map<number, SyncTexRecord>();
    const maxBoxHeightSpByPage = new Map<number, number>();

    let unit = 1;
    let currentPage = 1;
    const totalLen = synctexText.length;
    let lineStart = 0;

    while (lineStart < totalLen) {
      const nlIdx = synctexText.indexOf('\n', lineStart);
      let start = lineStart;
      let end = nlIdx === -1 ? totalLen : nlIdx;
      lineStart = nlIdx === -1 ? totalLen : nlIdx + 1;

      while (start < end && synctexText.charCodeAt(start) <= 32) start++;
      while (end > start && synctexText.charCodeAt(end - 1) <= 32) end--;
      if (start >= end) continue;

      const ch = synctexText.charCodeAt(start);
      if (ch === 85 && end - start > 5 && synctexText.startsWith('Unit:', start)) {
        const parsedUnit = parseFloat(synctexText.slice(start + 5, end).trim());
        if (!Number.isNaN(parsedUnit) && parsedUnit > 0) unit = parsedUnit;
        continue;
      }

      if (ch === 73 && end - start > 7 && synctexText.startsWith('Input:', start)) {
        let p = start + 6;
        if (p < end && isDigitCode(synctexText.charCodeAt(p))) {
          let tag = 0;
          while (p < end && isDigitCode(synctexText.charCodeAt(p))) {
            tag = tag * 10 + (synctexText.charCodeAt(p) - 48);
            p++;
          }
          if (p < end && synctexText.charCodeAt(p) === 58 && p + 1 < end) {
            const rawPath = synctexText.slice(p + 1, end).trim();
            if (rawPath) {
              const normalizedPath = normalizeSyncTexFilePath(rawPath);
              const slash = normalizedPath.lastIndexOf('/');
              const basename =
                slash >= 0
                  ? normalizedPath.slice(slash + 1) || normalizedPath
                  : normalizedPath;
              const entry: SyncTexInputFile = {
                tag,
                path: rawPath,
                normalizedPath,
                basename,
              };
              inputs.push(entry);
              inputsByTag.set(tag, entry);
              if (!inputsByNormalizedPath.has(normalizedPath)) {
                inputsByNormalizedPath.set(normalizedPath, tag);
              }
              let baseTags = inputsByBasename.get(basename);
              if (!baseTags) {
                baseTags = [];
                inputsByBasename.set(basename, baseTags);
              }
              baseTags.push(tag);
            }
          }
        }
        continue;
      }

      if (ch === 123) {
        let p = start + 1;
        while (p < end && synctexText.charCodeAt(p) <= 32) p++;
        let pageNum = 0;
        let hasDigit = false;
        while (p < end && isDigitCode(synctexText.charCodeAt(p))) {
          hasDigit = true;
          pageNum = pageNum * 10 + (synctexText.charCodeAt(p) - 48);
          p++;
        }
        if (hasDigit && pageNum > 0) currentPage = pageNum;
        continue;
      }

      if (isRecordPrefixCode(ch)) {
        const isContainer = ch === 91 || ch === 40;
        const rec = parseFastRecordLine(
          synctexText,
          start,
          end,
          currentPage,
          isContainer ? containerFallbacks.length : records.length,
        );
        if (!rec) continue;
        if (isContainer) {
          containerFallbacks.push(rec);
          continue;
        }
        records.push(rec);

        let tagList = recordsByTag.get(rec.tag);
        if (!tagList) {
          tagList = [];
          recordsByTag.set(rec.tag, tagList);
        }
        tagList.push(rec);

        let pageList = recordsByPage.get(currentPage);
        if (!pageList) {
          pageList = [];
          recordsByPage.set(currentPage, pageList);
        }
        pageList.push(rec);

        let tagLineMap = firstRecordByTagAndLine.get(rec.tag);
        if (!tagLineMap) {
          tagLineMap = new Map<number, SyncTexRecord>();
          firstRecordByTagAndLine.set(rec.tag, tagLineMap);
        }
        if (!tagLineMap.has(rec.line)) tagLineMap.set(rec.line, rec);
        if (!firstRecordByLine.has(rec.line)) firstRecordByLine.set(rec.line, rec);
        if (rec.h > (maxBoxHeightSpByPage.get(currentPage) ?? 0)) {
          maxBoxHeightSpByPage.set(currentPage, rec.h);
        }
      }
    }

    if (records.length === 0 && containerFallbacks.length > 0) {
      for (const rec of containerFallbacks) {
        records.push(rec);
        let tagList = recordsByTag.get(rec.tag);
        if (!tagList) {
          tagList = [];
          recordsByTag.set(rec.tag, tagList);
        }
        tagList.push(rec);
        let pageList = recordsByPage.get(rec.page);
        if (!pageList) {
          pageList = [];
          recordsByPage.set(rec.page, pageList);
        }
        pageList.push(rec);
        let tagLineMap = firstRecordByTagAndLine.get(rec.tag);
        if (!tagLineMap) {
          tagLineMap = new Map<number, SyncTexRecord>();
          firstRecordByTagAndLine.set(rec.tag, tagLineMap);
        }
        if (!tagLineMap.has(rec.line)) tagLineMap.set(rec.line, rec);
        if (!firstRecordByLine.has(rec.line)) firstRecordByLine.set(rec.line, rec);
        if (rec.h > (maxBoxHeightSpByPage.get(rec.page) ?? 0)) {
          maxBoxHeightSpByPage.set(rec.page, rec.h);
        }
      }
    }

    const sortedLinesByTag = new Map<number, Int32Array>();
    for (const [tag, lineMap] of firstRecordByTagAndLine) {
      sortedLinesByTag.set(tag, buildSortedKeysArray(lineMap));
    }
    const sortedAllLines = buildSortedKeysArray(firstRecordByLine);
    const recordsByPageSortedY = new Map<number, readonly SyncTexRecord[]>();
    for (const [page, pageList] of recordsByPage) {
      recordsByPageSortedY.set(page, pageList.slice().sort((a, b) => a.y - b.y));
    }

    const spatialIndex: SyncTexSpatialIndex = Object.freeze({
      inputsByNormalizedPath,
      inputsByBasename,
      firstRecordByTagAndLine,
      sortedLinesByTag,
      firstRecordByLine,
      sortedAllLines,
      recordsByPageSortedY,
      maxBoxHeightSpByPage,
    });

    const parsed: ParsedSyncTexData = {
      inputs,
      inputsByTag,
      records,
      recordsByTag,
      recordsByPage,
      spatialIndex,
      unit,
    };
    this.lruCache.set(cacheKey, parsed);
    this.lastRawRef = synctexText;
    this.lastParsedRef = parsed;
    return parsed;
  }

  private resolveTargetTag(
    parsed: ParsedSyncTexData,
    cleanFile: string,
  ): number | null {
    const { inputsByTag, spatialIndex } = parsed;
    const direct = spatialIndex.inputsByNormalizedPath.get(cleanFile);
    if (direct !== undefined) return direct;

    const slash = cleanFile.lastIndexOf('/');
    const basename =
      slash >= 0 ? cleanFile.slice(slash + 1) || cleanFile : cleanFile;
    const candidates = spatialIndex.inputsByBasename.get(basename);
    if (!candidates || candidates.length === 0) return null;

    const suffixNeedle = `/${cleanFile}`;
    for (const tag of candidates) {
      const inp = inputsByTag.get(tag);
      if (
        inp &&
        (inp.normalizedPath.endsWith(suffixNeedle) ||
          cleanFile.endsWith(`/${inp.normalizedPath}`))
      ) {
        return tag;
      }
    }
    return candidates[0] ?? null;
  }

  public forwardLookup(
    synctexText: string,
    file: string,
    line: number,
    _col?: number,
  ): SyncPoint | null {
    if (!synctexText) return null;
    const parsed = this.parseRecords(synctexText);
    const { inputs, records, spatialIndex, unit } = parsed;
    if (records.length === 0) return null;

    const cleanFile = normalizeSyncTexFilePath(file);
    const targetTag = this.resolveTargetTag(parsed, cleanFile);
    if (inputs.length > 0 && targetTag === null && cleanFile !== 'main.tex') {
      return null;
    }

    const nearest =
      targetTag !== null
        ? spatialIndex.firstRecordByTagAndLine.has(targetTag)
          ? findNearestLineRecord(
              spatialIndex.firstRecordByTagAndLine.get(targetTag)!,
              spatialIndex.sortedLinesByTag.get(targetTag)!,
              line,
            )
          : null
        : findNearestLineRecord(
            spatialIndex.firstRecordByLine,
            spatialIndex.sortedAllLines,
            line,
          );

    if (!nearest || nearest.diff > 50) return null;
    const rec = nearest.record;
    const scale = (unit / 65536) * 0.996264;
    const width = Math.round(rec.w * scale);
    const height = Math.round(rec.h * scale);

    return {
      page: rec.page,
      x: Math.round(rec.x * scale),
      y: Math.round(rec.y * scale),
      width: width > 10 ? width : 220,
      height: height > 2 ? height : 12,
      precision: nearest.diff === 0 ? 'exact' : 'approximate',
    };
  }

  public reverseLookup(
    synctexText: string,
    page: number,
    x: number,
    y: number,
  ): ReverseSyncPoint | null {
    if (!synctexText) return null;
    const { inputsByTag, records, spatialIndex, unit } =
      this.parseRecords(synctexText);
    if (records.length === 0) return null;

    const pageRecords = spatialIndex.recordsByPageSortedY.get(page);
    if (!pageRecords || pageRecords.length === 0) return null;

    const scale = (unit / 65536) * 0.996264;
    const targetSpX = scale > 0 ? x / scale : x;
    const targetSpY = scale > 0 ? y / scale : y;

    const len = pageRecords.length;
    const pivot = lowerBoundRecordY(pageRecords, targetSpY);
    let left = pivot - 1;
    let right = pivot;
    let closestRecord: SyncTexRecord | null = null;
    let minDistanceSq = Infinity;
    let bestSeq = Infinity;

    while (left >= 0 || right < len) {
      const takeLeft =
        right >= len ||
        (left >= 0 &&
          targetSpY - pageRecords[left]!.y <=
            pageRecords[right]!.y - targetSpY);
      const rec = takeLeft ? pageRecords[left--]! : pageRecords[right++]!;
      const dyScaled = (rec.y - targetSpY) * 4;
      const dySq = dyScaled * dyScaled;
      if (dySq > minDistanceSq) break;

      const minX = rec.x;
      const maxX = rec.x + (rec.w > 0 ? rec.w : 0);
      const dx =
        targetSpX < minX
          ? minX - targetSpX
          : targetSpX > maxX
            ? targetSpX - maxX
            : 0;
      const distSq = dx * dx + dySq;
      const seq = rec.seq ?? 0;
      if (
        distSq < minDistanceSq ||
        (distSq === minDistanceSq && seq < bestSeq)
      ) {
        minDistanceSq = distSq;
        closestRecord = rec;
        bestSeq = seq;
      }
    }

    if (!closestRecord) return null;
    return {
      file: inputsByTag.get(closestRecord.tag)?.normalizedPath || 'main.tex',
      line: closestRecord.line,
      column: closestRecord.col,
      precision: 'coordinate_match',
    };
  }
}
