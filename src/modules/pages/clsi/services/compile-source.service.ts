/**
 * modules/pages/clsi/services/compile-source.service.ts
 * Bridges Flux DB/Storage (Prisma Page/PageNode/PageDoc/PageFile + Docstore + Filestore)
 * to the CLSI compile pipeline: resolves compile scope, plans the file set from lightweight
 * metadata, and hydrates changed text/binary files with LRU + disk-cache optimizations.
 */
import {
  ForbiddenException,
  Injectable,
  Logger,
  Optional,
} from '@nestjs/common';
import * as fs from 'fs/promises';
import * as path from 'path';
import { PrismaService, isUuid, mapWithConcurrency } from '@/core';
import {
  filterRecordsByPageScope,
  resolveSpaceRootDocIds,
} from '@/modules/pages/core';
import { DocstoreService } from '@/modules/pages/docstore';
import { FilestoreService } from '@/modules/pages/filestore';
import { CompilePageDto } from '../dto/compile.dto';
import {
  planDbFileSet,
  planInlineFileSet,
  linesToText,
  ManifestFile,
  PlannedFileSet,
} from '../domain/file-set.planner';
import {
  ClsiRepository,
  createUnchangedDiskPlaceholder,
} from '../clsi.repository';
import { SafePath } from '../domain/path.policy';
import { BoundedLruCache } from '../domain/lru-cache';
import { assertSafeWorkspacePath } from '../adapters/workspace-path.guard';
export interface HydrateFilesOptions {
  deltaOnlyOnDisk?: boolean;
  textOnly?: boolean;
}
const FALLBACK_PDF_PLACEHOLDER =
  '%PDF-1.4\n1 0 obj <</Type /Catalog /Pages 2 0 R>> endobj\n2 0 obj <</Type /Pages /Kids [3 0 R] /Count 1>> endobj\n3 0 obj <</Type /Page /Parent 2 0 R /MediaBox [0 0 612 792]>> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000056 00000 n \n0000000111 00000 n \ntrailer <</Size 4 /Root 1 0 R>>\nstartxref\n190\n%%EOF\n';
const FALLBACK_PNG_HEX =
  '89504e470d0a1a0a0000000d49484452000000640000006408020000004fb0b79f000000097048597300000ec300000ec301c76fa8640000002149444154789c63601805a360148c24000000ffff03008880000188812f860000000049454e44ae426082';

@Injectable()
export class CompileSourceService {
  private readonly logger = new Logger(CompileSourceService.name);
  private static readonly MAX_CACHED_DOCS = 2000;
  private static readonly MAX_CACHED_DOC_BYTES = 512 * 1024;
  private readonly docContentCache = new BoundedLruCache<
    string,
    { token: string; content: string }
  >(CompileSourceService.MAX_CACHED_DOCS);

  constructor(
    @Optional() private readonly prisma?: PrismaService,
    @Optional() private readonly docstoreService?: DocstoreService,
    @Optional() private readonly filestoreService?: FilestoreService,
    @Optional() private readonly workspace?: ClsiRepository,
  ) {}
  public async resolvePageCompileContext(
    dto: {
      spaceId?: string;
      pageId?: string;
      source?: string;
      files?: Record<string, string | Buffer>;
    },
    authorizedSpaceId?: string,
  ): Promise<{ spaceId: string; pageId?: string }> {
    let resolvedSpaceId: string | undefined;
    let resolvedPageId: string | undefined;
    if (
      dto.pageId &&
      dto.pageId !== 'default' &&
      this.prisma &&
      isUuid(dto.pageId)
    ) {
      const page = await Promise.resolve(
        this.prisma.page?.findUnique?.({
          where: { id: dto.pageId },
          select: { id: true, spaceId: true },
        }),
      ).catch(() => null);
      if (page?.id) {
        resolvedSpaceId = page.spaceId;
        resolvedPageId = page.id;
      } else {
        const doc = await Promise.resolve(
          this.prisma.pageDoc?.findUnique?.({
            where: { id: dto.pageId },
            select: { pageId: true, spaceId: true },
          }),
        ).catch(() => null);
        if (doc?.pageId) {
          resolvedSpaceId = doc.spaceId;
          resolvedPageId = doc.pageId;
        }
      }
    }

    const dtoMismatch =
      authorizedSpaceId &&
      dto.spaceId &&
      dto.spaceId !== 'default' &&
      dto.spaceId !== authorizedSpaceId;
    const resolvedMismatch =
      authorizedSpaceId &&
      resolvedSpaceId &&
      resolvedSpaceId !== 'default' &&
      resolvedSpaceId !== authorizedSpaceId;
    if (dtoMismatch || resolvedMismatch) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'PROJECT_CONTEXT_MISMATCH',
        message: 'Authorized space context does not match compile payload',
      });
    }
    const spaceId =
      authorizedSpaceId ||
      resolvedSpaceId ||
      (dto.spaceId && dto.spaceId !== 'default' ? dto.spaceId : 'default');

    const hasInlineCompileInput =
      dto.source !== undefined || dto.files !== undefined;
    if (
      !resolvedPageId &&
      !hasInlineCompileInput &&
      this.prisma?.page?.findFirst &&
      spaceId !== 'default' &&
      isUuid(spaceId)
    ) {
      const defaultPage = await Promise.resolve(
        this.prisma.page.findFirst({
          where: { spaceId, deletedAt: null },
          orderBy: { createdAt: 'asc' },
          select: { id: true },
        }),
      ).catch(() => null);
      if (defaultPage?.id) resolvedPageId = defaultPage.id;
    }
    return { spaceId, pageId: resolvedPageId };
  }
  public async getPageDocIds(
    spaceId: string,
    pageId?: string,
  ): Promise<string[]> {
    if (!this.prisma?.pageDoc?.findMany || !spaceId || spaceId === 'default')
      return [];
    const hasValidPageScope = Boolean(
      pageId && pageId !== 'default' && isUuid(pageId),
    );
    const rows = await Promise.resolve(
      this.prisma.pageDoc.findMany({
        where: {
          spaceId,
          ...(hasValidPageScope ? { pageId } : {}),
          deletedAt: null,
        },
        select: { id: true },
      }),
    ).catch(() => []);
    return Array.isArray(rows) ? rows.map((r) => r.id).filter(Boolean) : [];
  }
  public async planFiles(
    spaceId: string,
    dto: CompilePageDto,
    targetPageId?: string,
  ): Promise<PlannedFileSet> {
    const incomingFiles = { ...(dto.files || {}) };
    const mainFile = dto.mainFile || undefined;
    const source = dto.source || '';
    const effectiveScopePageId = targetPageId || dto.pageId;
    const pageScopeFilter =
      effectiveScopePageId &&
      effectiveScopePageId !== 'default' &&
      isUuid(effectiveScopePageId)
        ? { pageId: effectiveScopePageId }
        : {};

    if (this.prisma && spaceId !== 'default') {
      try {
        const [rawNodes, rawDocs, rawBinaryFiles, rootDocIds] =
          await Promise.all([
            this.prisma.pageNode.findMany({
              where: { spaceId, ...pageScopeFilter },
              orderBy: { sortOrder: 'asc' },
              select: {
                id: true,
                pageId: true,
                docId: true,
                fileId: true,
                path: true,
                name: true,
                type: true,
                page: { select: { rootDocId: true } },
              },
            }),
            this.prisma.pageDoc.findMany({
              where: { spaceId, ...pageScopeFilter, deletedAt: null },
              select: {
                id: true,
                pageId: true,
                lastKnownPath: true,
                rev: true,
                sizeBytes: true,
                hash: true,
                updatedAt: true,
                inStorage: true,
              },
            }),
            this.prisma.pageFile?.findMany
              ? this.prisma.pageFile
                  .findMany({
                    where: { spaceId, ...pageScopeFilter, deletedAt: null },
                    select: {
                      id: true,
                      pageId: true,
                      lastKnownPath: true,
                      sizeBytes: true,
                      hash: true,
                      updatedAt: true,
                    },
                  })
                  .catch(() => [])
              : Promise.resolve([]),
            resolveSpaceRootDocIds(this.prisma, spaceId, effectiveScopePageId),
          ]);

        const mappedNodes = rawNodes.map((n) => ({
          id: n.id,
          pageId: n.pageId,
          docId: n.docId,
          fileId: n.fileId,
          path: n.path,
          name: n.name,
          type: n.type,
          isRootDoc: Boolean(
            n.page?.rootDocId
              ? n.docId && n.docId === n.page.rootDocId
              : n.docId && rootDocIds.has(n.docId),
          ),
        }));
        const mappedDocs = rawDocs.map((d) => ({
          id: d.id,
          pageId: d.pageId,
          path: d.lastKnownPath ?? 'main.tex',
          rev: d.rev,
          sizeBytes: d.sizeBytes,
          hash: d.hash,
          updatedAt: d.updatedAt,
          inStorage: d.inStorage,
        }));
        const mappedBinaryFiles = rawBinaryFiles.map((bf) => ({
          id: bf.id,
          pageId: bf.pageId,
          name: bf.lastKnownPath ?? 'unnamed.bin',
          sizeBytes: bf.sizeBytes,
          hash: bf.hash,
          updatedAt: bf.updatedAt,
        }));

        return planDbFileSet({
          nodes: filterRecordsByPageScope(
            mappedNodes,
            effectiveScopePageId,
            spaceId,
          ),
          docs: filterRecordsByPageScope(
            mappedDocs,
            effectiveScopePageId,
            spaceId,
          ),
          binaryFiles: filterRecordsByPageScope(
            mappedBinaryFiles,
            effectiveScopePageId,
            spaceId,
          ),
          incomingFiles,
          source,
          mainFile,
          pageId: effectiveScopePageId,
        });
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        this.logger.warn(
          `Could not load project documents from database: ${msg}`,
        );
      }
    }
    return planInlineFileSet({ incomingFiles, source, mainFile });
  }

  private getCachedDocContent(
    cacheKey: string,
    expectedToken: string,
  ): string | undefined {
    const entry = this.docContentCache.get(cacheKey);
    return entry && entry.token === expectedToken ? entry.content : undefined;
  }
  private setCachedDocContent(
    cacheKey: string,
    token: string | undefined,
    content: string,
  ): void {
    if (
      !token ||
      Buffer.byteLength(content, 'utf8') >
        CompileSourceService.MAX_CACHED_DOC_BYTES
    ) {
      return;
    }
    this.docContentCache.set(cacheKey, { token, content });
  }
  private async tryReadDiskCachedBinary(params: {
    scratchDir: string;
    relPath: string;
    bf: ManifestFile;
    manifestHash: string | undefined;
    deltaOnlyOnDisk?: boolean;
    realScratchBase?: string | null;
  }): Promise<Buffer | null> {
    const {
      scratchDir,
      relPath,
      bf,
      manifestHash,
      deltaOnlyOnDisk,
      realScratchBase,
    } = params;
    try {
      const localAssetPath = await assertSafeWorkspacePath(
        scratchDir,
        relPath,
        realScratchBase,
      );
      const stat = await fs.lstat(localAssetPath);
      const hashMatches =
        !bf.hash ||
        (manifestHash?.length === bf.hash.length
          ? manifestHash === bf.hash
          : Boolean(manifestHash));
      if (
        !stat.isSymbolicLink() &&
        stat.isFile() &&
        bf.sizeBytes &&
        stat.size === bf.sizeBytes &&
        hashMatches
      ) {
        return deltaOnlyOnDisk && manifestHash
          ? createUnchangedDiskPlaceholder(manifestHash)
          : await fs.readFile(localAssetPath);
      }
      return null;
    } catch {
      return null;
    }
  }

  private async readManifestFilesMap(
    scratchDir: string | undefined,
  ): Promise<Record<string, string>> {
    if (!scratchDir) return {};
    try {
      const raw = await fs.readFile(
        path.join(scratchDir, '.clsi-manifest.json'),
        'utf8',
      );
      const parsed = JSON.parse(raw) as { files?: Record<string, string> };
      return parsed.files || {};
    } catch {
      return {};
    }
  }

  public async hydrateFiles(
    spaceId: string,
    plan: PlannedFileSet,
    scratchWorkspaceId: string = spaceId,
    options?: HydrateFilesOptions,
  ): Promise<Record<string, string | Buffer>> {
    const dbIds: string[] = [];
    const tokenByDocId = new Map<string, string>();
    const contentById = new Map<string, string>();
    for (const s of plan.files.values()) {
      if (s.kind !== 'db') continue;
      tokenByDocId.set(s.docId, s.token);
      const cachedText = this.getCachedDocContent(
        `${spaceId}:${s.docId}`,
        s.token,
      );
      if (cachedText !== undefined) contentById.set(s.docId, cachedText);
      else dbIds.push(s.docId);
    }

    if (dbIds.length > 0 && this.prisma) {
      const rows = await this.prisma.pageDoc.findMany({
        where: { id: { in: dbIds } },
        select: { id: true, lines: true, inStorage: true, sizeBytes: true },
      });
      await Promise.all(
        rows.map(async (row) => {
          const hasInlineLines =
            Array.isArray(row.lines) && row.lines.length > 0;
          if (row.inStorage && row.sizeBytes > 0 && !hasInlineLines) {
            if (this.docstoreService) {
              try {
                const hydratedDoc = await this.docstoreService.getDoc(
                  spaceId,
                  row.id,
                );
                const text = linesToText(hydratedDoc.lines);
                contentById.set(row.id, text);
                this.setCachedDocContent(
                  `${spaceId}:${row.id}`,
                  tokenByDocId.get(row.id),
                  text,
                );
                return;
              } catch (err: unknown) {
                const msg = err instanceof Error ? err.message : String(err);
                this.logger.warn(
                  `Failed to unarchive cold-storage doc ${row.id} via DocstoreService: ${msg}`,
                );
              }
            } else {
              this.logger.warn(
                `Cold-storage doc ${row.id} (${row.sizeBytes}B) has no inline body and DocstoreService is unavailable; compiling as empty.`,
              );
            }
          }
          const text = linesToText(row.lines);
          contentById.set(row.id, text);
          this.setCachedDocContent(
            `${spaceId}:${row.id}`,
            tokenByDocId.get(row.id),
            text,
          );
        }),
      );
    }
    const out: Record<string, string | Buffer> = {};
    for (const [filePath, s] of plan.files) {
      out[filePath] =
        s.kind === 'inline' ? s.content : (contentById.get(s.docId) ?? '');
    }

    if (
      !options?.textOnly &&
      this.prisma &&
      this.filestoreService &&
      spaceId !== 'default'
    ) {
      await this.hydrateBinaryAssets(
        spaceId,
        plan,
        scratchWorkspaceId,
        options,
        out,
      );
    }
    return out;
  }
  private async hydrateBinaryAssets(
    spaceId: string,
    plan: PlannedFileSet,
    scratchWorkspaceId: string,
    options: HydrateFilesOptions | undefined,
    out: Record<string, string | Buffer>,
  ): Promise<void> {
    if (!this.prisma || !this.filestoreService) return;
    try {
      let binaryFiles: ManifestFile[];
      let fileNodes: Array<{
        fileId?: string | null;
        path?: string | null;
        name?: string | null;
      }>;

      if (plan.binaryFiles && plan.nodes) {
        binaryFiles = plan.binaryFiles;
        fileNodes = plan.nodes.filter((n) => n.type === 'FILE');
      } else {
        const fallbackPageWhere =
          scratchWorkspaceId !== spaceId && isUuid(scratchWorkspaceId)
            ? { pageId: scratchWorkspaceId }
            : {};
        const [rawBinaryFilesFromDb, rawFileNodes] = await Promise.all([
          this.prisma.pageFile.findMany({
            where: { spaceId, ...fallbackPageWhere, deletedAt: null },
            select: {
              id: true,
              pageId: true,
              lastKnownPath: true,
              sizeBytes: true,
              hash: true,
            },
          }),
          this.prisma.pageNode.findMany({
            where: { spaceId, ...fallbackPageWhere, type: 'FILE' },
            select: {
              id: true,
              pageId: true,
              fileId: true,
              path: true,
              name: true,
            },
          }),
        ]);
        const rawBinaryFiles = rawBinaryFilesFromDb.map((bf) => ({
          id: bf.id,
          pageId: bf.pageId,
          name: bf.lastKnownPath ?? 'unnamed.bin',
          sizeBytes: bf.sizeBytes,
          hash: bf.hash,
        }));
        binaryFiles =
          scratchWorkspaceId !== spaceId
            ? filterRecordsByPageScope(
                rawBinaryFiles,
                scratchWorkspaceId,
                spaceId,
              )
            : rawBinaryFiles;
        fileNodes =
          scratchWorkspaceId !== spaceId
            ? filterRecordsByPageScope(
                rawFileNodes,
                scratchWorkspaceId,
                spaceId,
              )
            : rawFileNodes;
      }

      const pathByFileId = new Map<string, string>();
      for (const n of fileNodes) {
        if (n.fileId) {
          const clean = SafePath.normalizeRelPath(n.path || n.name || '');
          if (clean) pathByFileId.set(n.fileId, clean);
        }
      }

      const scratchDir = this.workspace?.getScratchDir(scratchWorkspaceId);
      const [manifestFiles, realScratchBase] = await Promise.all([
        this.readManifestFilesMap(scratchDir),
        scratchDir
          ? fs.realpath(scratchDir).catch(() => null)
          : Promise.resolve(null),
      ]);

      await mapWithConcurrency(binaryFiles, 8, async (bf) => {
        const relPath =
          pathByFileId.get(bf.id) || SafePath.normalizeRelPath(bf.name);
        if (!relPath || out[relPath] !== undefined) return;

        if (scratchDir) {
          const diskHit = await this.tryReadDiskCachedBinary({
            scratchDir,
            relPath,
            bf,
            manifestHash: manifestFiles[relPath],
            deltaOnlyOnDisk: options?.deltaOnlyOnDisk,
            realScratchBase,
          });
          if (diskHit !== null) {
            out[relPath] = diskHit;
            return;
          }
        }

        try {
          const { stream } = await this.filestoreService!.openReadStream(
            spaceId,
            bf.id,
          );
          const chunks: Buffer[] = [];
          for await (const chunk of stream) {
            chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
          }
          out[relPath] = Buffer.concat(chunks);
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.logger.warn(
            `Missing binary asset ${bf.id} (${relPath}): ${msg}. Generating fallback placeholder to prevent compiler halt.`,
          );
          out[relPath] = relPath.toLowerCase().endsWith('.pdf')
            ? Buffer.from(FALLBACK_PDF_PLACEHOLDER, 'utf8')
            : Buffer.from(FALLBACK_PNG_HEX, 'hex');
        }
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to load binary PageFile assets for project ${spaceId}: ${msg}`,
      );
    }
  }
}
