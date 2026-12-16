/**
 * modules/pages/bootstrap/editor-bootstrap.service.ts
 * Unified BFF Deep Module hydrating all 3 Editor blocks in 1 HTTP round-trip:
 * - Block 1 (Explorer & Outline): Flat VFS tree (`FOLDER` + `DOC` + `FILE`) & project symbols
 * - Block 2 (Topbar & Active Editor): Workspace metadata/permissions & 1 active file buffer
 * - Block 3 (PDF Preview & Diagnostics): Last CLSI build metadata (0 raw PDF bytes)
 */

import {
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '@/core';
import { Role, RoleHierarchy } from '@/modules/identity/authz';
import { ClsiService, type EditorLastBuildSummary } from '@/modules/pages/clsi';
import {
  NodePathVo,
  filterRecordsByPageScope,
  isRecordDeleted,
} from '@/modules/pages/core';
import {
  DocstoreService,
  findPageRecordWithNode,
  formatPageByIdResponse,
} from '@/modules/pages/docstore';
import { PageService } from '@/modules/pages/page';
import { StructureService } from '@/modules/pages/structure';
import {
  type PageDocWithNode,
  SingleFlightCoalescer,
  buildBootstrapTreeDto,
  findStrictActiveDocCandidate,
  indexScopedBootstrapNodes,
  resolveBootstrapWorkspaceRows,
  withBranchDeadline,
} from './editor-bootstrap.resolver';
import type {
  BootstrapEditorParams,
  EditorBootstrapActiveDocDto,
  EditorBootstrapDegradedBranch,
  EditorBootstrapResponseDto,
} from './editor-bootstrap.types';

const DEFAULT_SOFT_BRANCH_DEADLINE_MS = 2_000;

@Injectable()
export class EditorBootstrapService {
  private readonly logger = new Logger(EditorBootstrapService.name);
  private readonly coalescer = new SingleFlightCoalescer();
  private readonly defaultSoftBranchDeadlineMs: number;

  constructor(
    private readonly prisma: PrismaService,
    private readonly pageService: PageService,
    private readonly docstoreService: DocstoreService,
    private readonly structureService: StructureService,
    private readonly clsiService: ClsiService,
    @Optional() softBranchDeadlineMs?: number,
  ) {
    this.defaultSoftBranchDeadlineMs =
      typeof softBranchDeadlineMs === 'number' && softBranchDeadlineMs > 0
        ? softBranchDeadlineMs
        : DEFAULT_SOFT_BRANCH_DEADLINE_MS;
  }

  public async bootstrapEditor(
    params: BootstrapEditorParams,
  ): Promise<EditorBootstrapResponseDto> {
    const requestedFileKey = params.requestedFileId?.trim() || 'root';
    const resolvedAuthProjectId = this.pageService.resolveActiveProjectId(
      params.authorizedProjectId as string | { id: string } | null | undefined,
    );
    if (!params.userId) {
      return this.executeBootstrap(params, resolvedAuthProjectId);
    }
    const roleKey = String(params.role || 'reviewer').toLowerCase();
    const coalesceKey = `editor-boot:${resolvedAuthProjectId || 'auto'}:${params.userId}:${roleKey}:${params.pageOrProjectId}:${requestedFileKey}`;
    return this.coalescer.run(coalesceKey, () =>
      this.executeBootstrap(params, resolvedAuthProjectId),
    );
  }

  private async executeBootstrap(
    params: BootstrapEditorParams,
    resolvedAuthProjectId?: string,
  ): Promise<EditorBootstrapResponseDto> {
    const spaceId =
      resolvedAuthProjectId ||
      (await this.pageService.resolveProjectId(params.pageOrProjectId));
    if (!spaceId) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Workspace or document ${params.pageOrProjectId} not found`,
      });
    }

    const {
      projectRow,
      entryRecord,
      entryPageId,
      validPageRow,
      canonicalPageId,
    } = await resolveBootstrapWorkspaceRows(this.prisma, params, spaceId);

    const [allNodes, githubLinkRow] = await Promise.all([
      this.structureService.getAllNodes(spaceId, undefined, canonicalPageId),
      validPageRow?.id && this.prisma.pageGithubLink?.findFirst
        ? Promise.resolve(
            this.prisma.pageGithubLink.findFirst({
              where: { pageId: validPageRow.id },
              select: {
                id: true,
                repoFullName: true,
                branch: true,
                lastSyncedAt: true,
              },
            }),
          ).catch(() => null)
        : Promise.resolve(null),
    ]);

    const scopedAllNodes = filterRecordsByPageScope(
      allNodes,
      canonicalPageId,
      spaceId,
    );
    const { validNodes, nodeByDocId, deletedDocIds, rootNode } =
      indexScopedBootstrapNodes(scopedAllNodes, validPageRow?.rootDocId);

    const entryMatchesValidPage =
      !validPageRow ||
      (entryRecord &&
        (entryRecord.id === validPageRow.rootDocId ||
          entryPageId === validPageRow.id));

    const rootDocId =
      (validPageRow?.rootDocId && !deletedDocIds.has(validPageRow.rootDocId)
        ? validPageRow.rootDocId
        : undefined) ??
      rootNode?.docId ??
      (entryRecord && !isRecordDeleted(entryRecord) && entryMatchesValidPage
        ? entryRecord.id
        : undefined);

    if (!rootDocId) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Document ${params.pageOrProjectId} not found`,
      });
    }

    let rootRecord: PageDocWithNode | null =
      entryRecord &&
      entryRecord.id === rootDocId &&
      !isRecordDeleted(entryRecord)
        ? entryRecord
        : await findPageRecordWithNode(this.prisma, rootDocId, spaceId);

    if (
      (!rootRecord || isRecordDeleted(rootRecord)) &&
      rootNode?.docId &&
      rootNode.docId !== rootDocId
    ) {
      rootRecord = await findPageRecordWithNode(
        this.prisma,
        rootNode.docId,
        spaceId,
      );
    }
    if (!rootRecord || isRecordDeleted(rootRecord)) {
      throw new NotFoundException({
        statusCode: 404,
        code: 'RESOURCE_NOT_FOUND',
        message: `Document ${params.pageOrProjectId} not found`,
      });
    }

    let activeRecord: PageDocWithNode = rootRecord;
    let fallbackToRoot = false;
    const explicitFileId = params.requestedFileId?.trim() || undefined;

    if (
      explicitFileId &&
      explicitFileId !== rootRecord.id &&
      explicitFileId !== `${rootRecord.id}-main`
    ) {
      const candidateDoc = await findStrictActiveDocCandidate(
        this.prisma,
        spaceId,
        canonicalPageId,
        explicitFileId,
        rootRecord.id,
      );
      if (candidateDoc && !isRecordDeleted(candidateDoc)) {
        activeRecord = candidateDoc;
      } else {
        activeRecord = rootRecord;
        fallbackToRoot = true;
      }
    } else if (
      !explicitFileId &&
      entryRecord &&
      !isRecordDeleted(entryRecord) &&
      entryRecord.id !== rootRecord.id &&
      (!entryPageId || entryPageId === canonicalPageId) &&
      (validNodes.length === 0 || nodeByDocId.has(entryRecord.id))
    ) {
      activeRecord = entryRecord;
    }

    const flushTargets = Array.from(new Set([rootRecord.id, activeRecord.id]));
    const liveCollab = this.pageService.getLiveCollaboration();
    if (liveCollab) {
      const flushedIds = await liveCollab
        .flushDocs(spaceId, flushTargets)
        .catch((): string[] => []);
      if (Array.isArray(flushedIds) && flushedIds.length > 0) {
        const shouldRefreshRoot =
          rootRecord.id !== activeRecord.id &&
          flushedIds.includes(rootRecord.id);
        const [refreshedActive, refreshedRoot] = await Promise.all([
          this.prisma.pageDoc
            .findFirst({
              where: { id: activeRecord.id, spaceId, deletedAt: null },
              include: { node: true },
            })
            .catch(() => null),
          shouldRefreshRoot
            ? this.prisma.pageDoc
                .findFirst({
                  where: { id: rootRecord.id, spaceId, deletedAt: null },
                  include: { node: true },
                })
                .catch(() => null)
            : Promise.resolve(null),
        ]);
        if (refreshedActive) activeRecord = refreshedActive;
        if (rootRecord.id === activeRecord.id) rootRecord = activeRecord;
        else if (refreshedRoot) rootRecord = refreshedRoot;
      }
    }

    const rootRecordPath =
      rootRecord.node?.path ||
      rootRecord.lastKnownPath ||
      (rootRecord as { path?: string }).path ||
      'main.tex';
    const mainFilePath =
      NodePathVo.toRelative(rootNode?.path || rootRecordPath || 'main.tex') ||
      'main.tex';
    const rootRanges =
      rootRecord.ranges && typeof rootRecord.ranges === 'object'
        ? (rootRecord.ranges as Record<string, unknown>)
        : {};
    const workspaceTitle =
      (validPageRow?.title && validPageRow.title.trim()
        ? validPageRow.title
        : undefined) ||
      (typeof rootRanges.title === 'string' && rootRanges.title.trim()
        ? rootRanges.title
        : undefined) ||
      projectRow?.name ||
      rootNode?.name ||
      mainFilePath;

    const tree = buildBootstrapTreeDto(
      validNodes,
      rootRecord,
      spaceId,
      canonicalPageId,
      mainFilePath,
      rootRecordPath,
    );

    const normalizedRole = (params.role || Role.REVIEWER).toLowerCase();
    const roleRank =
      RoleHierarchy[normalizedRole as Role] ?? RoleHierarchy[Role.REVIEWER];
    const canEdit = roleRank >= RoleHierarchy[Role.CONTRIBUTOR];

    const deadlineMs =
      params.softBranchDeadlineMs ?? this.defaultSoftBranchDeadlineMs;
    const degradedBranches: EditorBootstrapDegradedBranch[] = [];
    const fallbackLastBuild: EditorLastBuildSummary = {
      status: 'uncompiled',
      pdfArtifactUrl: null,
      synctexAvailable: false,
      lastCompiledAt: null,
      diagnostics: [],
    };

    const [formatted, symbols, lastBuild] = await Promise.all([
      formatPageByIdResponse(this.docstoreService, activeRecord),
      withBranchDeadline(
        this.structureService.getProjectSymbols(
          spaceId,
          canonicalPageId,
          validNodes,
        ),
        deadlineMs,
        'symbols',
      ).catch((err) => {
        this.logger.warn(
          `[EditorBootstrap] Degraded symbols branch for space ${spaceId} page ${canonicalPageId}: ${(err as Error)?.message || err}`,
        );
        degradedBranches.push('symbols');
        return null;
      }),
      withBranchDeadline(
        this.clsiService.getLastBuildSummary(
          spaceId,
          mainFilePath,
          canonicalPageId,
        ),
        deadlineMs,
        'lastBuild',
      ).catch((err) => {
        this.logger.warn(
          `[EditorBootstrap] Degraded lastBuild branch for space ${spaceId} page ${canonicalPageId}: ${(err as Error)?.message || err}`,
        );
        degradedBranches.push('lastBuild');
        return fallbackLastBuild;
      }),
    ]);

    const activeRecordPath =
      activeRecord.node?.path ||
      activeRecord.lastKnownPath ||
      (activeRecord as { path?: string }).path;
    const activeHash =
      (formatted as { hash?: string | null }).hash ?? activeRecord.hash ?? null;
    const activeDoc: EditorBootstrapActiveDocDto = {
      id: activeRecord.id,
      nodeId: activeRecord.node?.id ?? null,
      page: {
        ...formatted.page,
        spaceId,
        pageId: canonicalPageId,
        path: activeRecordPath,
        mainFile: { id: rootRecord.id, title: mainFilePath },
        mainFileId: rootRecord.id,
        rootPageId: canonicalPageId,
        hash: activeHash,
      },
      lines: Array.isArray(formatted.lines) ? formatted.lines : [],
      version: formatted.version ?? activeRecord.version ?? 1,
      rev: formatted.rev ?? activeRecord.rev ?? 1,
      hash: activeHash,
      ranges: (formatted.ranges && typeof formatted.ranges === 'object'
        ? formatted.ranges
        : activeRecord.ranges || {}) as Record<string, unknown>,
      fallbackToRoot,
    };

    const githubLink = githubLinkRow
      ? {
          id: githubLinkRow.id,
          repoFullName: githubLinkRow.repoFullName,
          branch: githubLinkRow.branch || 'main',
          lastSyncedAt:
            githubLinkRow.lastSyncedAt instanceof Date
              ? githubLinkRow.lastSyncedAt.toISOString()
              : (githubLinkRow.lastSyncedAt ?? null),
        }
      : null;

    return {
      workspace: {
        spaceId,
        spaceType: projectRow ? 'project' : 'personal',
        pageId: canonicalPageId,
        rootDocId: rootRecord.id,
        projectName: projectRow?.name ?? null,
        title: workspaceTitle,
        ...(validPageRow?.description !== undefined
          ? { description: validPageRow.description }
          : {}),
        ...(validPageRow?.status ? { status: validPageRow.status } : {}),
        ...(validPageRow?.compiler ? { compiler: validPageRow.compiler } : {}),
        ...(validPageRow?.texlive ? { texlive: validPageRow.texlive } : {}),
        ...(validPageRow?.spellLang
          ? { spellLang: validPageRow.spellLang }
          : {}),
        mainFilePath,
        permissions: { role: normalizedRole, canEdit, canCompile: canEdit },
        githubLink,
      },
      tree,
      activeDoc,
      symbols,
      lastBuild,
      degraded: degradedBranches.length > 0,
      degradedBranches,
      serverTimestamp: new Date().toISOString(),
    };
  }
}
