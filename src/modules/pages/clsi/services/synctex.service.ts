/**
 * modules/pages/clsi/services/synctex.service.ts
 * Forward and reverse SyncTeX coordinate lookup service with target-isolated
 * artifact resolution and byte-budgeted LRU caching.
 */

import * as fs from 'fs/promises';
import * as path from 'path';
import { Injectable, Optional } from '@nestjs/common';
import { ForwardSyncDto, ReverseSyncDto } from '../dto/synctex.dto';
import { ReverseSyncPoint, SyncPoint } from '../domain/ports';
import { CompileTargetKey } from '../domain/compile-target.vo';
import { ClsiRepository } from '../clsi.repository';
import { SynctexParser } from '../domain/synctex.parser';
import { BoundedLruCache } from '../domain/lru-cache';
import { ClsiRuntimeAdapter } from '../adapters/clsi-runtime.adapter';
import { CompileSourceService } from './compile-source.service';

interface SynctexDiskCacheEntry {
  mtimeMs: number;
  size: number;
  content: string;
}

@Injectable()
export class SynctexService {
  public static readonly DEFAULT_MAX_CACHE_ENTRIES = 16;
  public static readonly DEFAULT_MAX_CACHE_BYTES = 32 * 1024 * 1024;

  private readonly synctexParser = new SynctexParser();
  public readonly synctexDiskCache: BoundedLruCache<
    string,
    SynctexDiskCacheEntry
  >;

  constructor(
    private readonly workspace: ClsiRepository,
    private readonly runtime: ClsiRuntimeAdapter,
    private readonly compileSource: CompileSourceService,
    @Optional() maxCacheBytes?: number,
  ) {
    this.synctexDiskCache = new BoundedLruCache<string, SynctexDiskCacheEntry>(
      SynctexService.DEFAULT_MAX_CACHE_ENTRIES,
      {
        maxBytes:
          typeof maxCacheBytes === 'number' && maxCacheBytes > 0
            ? maxCacheBytes
            : SynctexService.DEFAULT_MAX_CACHE_BYTES,
        sizeCalculation: (entry) => Buffer.byteLength(entry.content, 'utf8'),
      },
    );
  }

  private buildOrderedSynctexFilenames(
    mainFile?: string,
    sourceFile?: string,
  ): string[] {
    const names: string[] = [];
    const pushTarget = (mf?: string) => {
      if (!mf) return;
      for (const candidate of CompileTargetKey.candidatesForMainFile(mf)) {
        for (const fn of [
          candidate.synctexGzFilename,
          candidate.synctexPlainFilename,
        ]) {
          if (!names.includes(fn)) names.push(fn);
        }
      }
    };

    if (mainFile) {
      pushTarget(mainFile);
    } else {
      if (sourceFile && sourceFile.toLowerCase().endsWith('.tex')) {
        pushTarget(sourceFile);
      }
      pushTarget('main.tex');
    }
    return names;
  }

  private async readCachedSynctexFile(
    scratchId: string,
    scratchDir: string,
    filename: string,
  ): Promise<string | null> {
    const safePath = path.join(scratchDir, filename);
    const stat = await fs.lstat(safePath).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) return null;

    const cacheKey = `${scratchId}:${filename}`;
    const cached = this.synctexDiskCache.get(cacheKey);
    if (
      cached &&
      cached.mtimeMs === stat.mtimeMs &&
      cached.size === stat.size
    ) {
      return cached.content;
    }

    const buf = await this.workspace.readAuxFile(scratchId, filename);
    if (!buf) return null;
    const content = filename.endsWith('.gz')
      ? await this.synctexParser.decompress(buf).catch(() => '')
      : buf.toString('utf8');
    if (!content) return null;

    this.synctexDiskCache.set(cacheKey, {
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      content,
    });
    return content;
  }

  private async loadCandidateSynctexContents(
    scratchId: string,
    options: {
      inlineSynctexBase64?: string;
      mainFile?: string;
      sourceFile?: string;
      includeOtherTargetsFallback?: boolean;
    },
  ): Promise<string[]> {
    if (options.inlineSynctexBase64) {
      const buffer = Buffer.from(options.inlineSynctexBase64, 'base64');
      const decompressed = await this.synctexParser.decompress(buffer);
      return decompressed ? [decompressed] : [];
    }

    const scratchDir = this.workspace.getScratchDir(scratchId);
    const orderedNames = this.buildOrderedSynctexFilenames(
      options.mainFile,
      options.sourceFile,
    );

    if (options.includeOtherTargetsFallback && !options.mainFile) {
      const entries = await fs.readdir(scratchDir).catch(() => null);
      if (entries) {
        for (const entry of entries) {
          const lower = entry.toLowerCase();
          if (
            (lower.endsWith('.synctex.gz') || lower.endsWith('.synctex')) &&
            !orderedNames.includes(entry)
          ) {
            orderedNames.push(entry);
          }
        }
      }
    }

    const results: string[] = [];
    for (const filename of orderedNames) {
      const content = await this.readCachedSynctexFile(
        scratchId,
        scratchDir,
        filename,
      );
      if (content) {
        results.push(content);
        if (options.mainFile) break;
      }
    }
    return results;
  }

  public async forwardSync(
    dto: ForwardSyncDto,
    authorizedSpaceId?: string,
  ): Promise<{
    success: boolean;
    result?: SyncPoint;
    error?: string;
  }> {
    const { spaceId, pageId } =
      await this.compileSource.resolvePageCompileContext(
        dto,
        authorizedSpaceId,
      );
    const scratchId = pageId || spaceId;

    const remoteRes = await this.runtime.tryRemoteForwardSync(dto, {
      spaceId,
      pageId,
    });
    if (remoteRes) return remoteRes;

    const candidates = await this.loadCandidateSynctexContents(scratchId, {
      inlineSynctexBase64: dto.synctex,
      mainFile: dto.mainFile,
      sourceFile: dto.file,
      includeOtherTargetsFallback: true,
    });
    if (candidates.length === 0) {
      return {
        success: false,
        error:
          'SyncTeX data not available. Compile the document first to generate SyncTeX mapping.',
      };
    }

    const targetFile = dto.file || dto.mainFile || 'main.tex';
    for (const synctexContent of candidates) {
      const point = this.synctexParser.forwardLookup(
        synctexContent,
        targetFile,
        dto.line,
        dto.column,
      );
      if (point) {
        return { success: true, result: point };
      }
    }

    return {
      success: false,
      error: `No PDF coordinate match found for ${targetFile}:${dto.line}`,
    };
  }

  public async reverseSync(
    dto: ReverseSyncDto,
    authorizedSpaceId?: string,
  ): Promise<{
    success: boolean;
    result?: ReverseSyncPoint;
    error?: string;
  }> {
    const { spaceId, pageId } =
      await this.compileSource.resolvePageCompileContext(
        dto,
        authorizedSpaceId,
      );
    const scratchId = pageId || spaceId;

    const remoteRes = await this.runtime.tryRemoteReverseSync(dto, {
      spaceId,
      pageId,
    });
    if (remoteRes) return remoteRes;

    const candidates = await this.loadCandidateSynctexContents(scratchId, {
      inlineSynctexBase64: dto.synctex,
      mainFile: dto.mainFile || 'main.tex',
    });
    if (candidates.length === 0) {
      return {
        success: false,
        error:
          'SyncTeX data not available. Compile the document first to generate SyncTeX mapping.',
      };
    }

    for (const synctexContent of candidates) {
      const point = this.synctexParser.reverseLookup(
        synctexContent,
        dto.page,
        dto.x,
        dto.y,
      );
      if (point) {
        return { success: true, result: point };
      }
    }

    return {
      success: false,
      error: `No source line match found at Page ${dto.page} (${dto.x}, ${dto.y})`,
    };
  }
}
