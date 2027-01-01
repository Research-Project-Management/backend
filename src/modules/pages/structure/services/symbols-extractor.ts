/**
 * modules/pages/structure/services/symbols-extractor.ts
 * Metadata-first GoF Virtual Proxy for project-wide LaTeX symbols & outlines:
 * resolves warm hits in O(F) from `PageNodeEntity` (hash, rev) with true LRU touch
 * and hydrates `lines` from `DocstoreService` strictly for cache-miss documents.
 */

import { Logger } from '@nestjs/common';
import { mapWithConcurrency } from '@/core';
import { NodePathVo, filterRecordsByPageScope } from '@/modules/pages/core';
import { type DocResponseDto, DocstoreService } from '@/modules/pages/docstore';
import {
  type LatexOutlineEntryDto,
  LatexOutlineExtractor,
} from '../domain/latex-outline.extractor';
import {
  type CachedDocSymbols,
  extractSingleDocSymbols,
} from '../domain/latex-symbols.scanner';
import { PageNodeEntity } from '../domain/node.entity';
import type { StructureRepository } from '../repositories/structure.repository';
import type {
  ProjectSymbolCitationDto,
  ProjectSymbolCommandDto,
  ProjectSymbolEnvironmentDto,
  ProjectSymbolLabelDto,
  ProjectSymbolOutlineDto,
  ProjectSymbolPackageDto,
  ProjectSymbolsResponseDto,
} from '../dto/symbols.dto';

export { extractSingleDocSymbols };
export type {
  CachedDocSymbols,
  ProjectSymbolLabelDto,
  ProjectSymbolCitationDto,
  ProjectSymbolCommandDto,
  ProjectSymbolEnvironmentDto,
  ProjectSymbolPackageDto,
  ProjectSymbolOutlineDto,
  ProjectSymbolsResponseDto,
};

export interface ProjectSymbolsContext {
  readonly repository: StructureRepository;
  readonly logger: Logger;
  readonly docstoreService?: DocstoreService;
  readonly autoDetectRootDoc: (
    spaceId: string,
    docContents: Map<string, string[]>,
    existingNodes?: PageNodeEntity[],
    pageId?: string | null,
  ) => Promise<PageNodeEntity | null>;
}

const IMAGE_EXT_RE = /\.(png|jpe?g|pdf|eps|svg|gif|bmp|webp|tikz)$/i;
const DEFAULT_OUTLINE_CACHE = new Map<string, CachedDocSymbols>();
const DEFAULT_MAX_CACHE = 2000;

type BatchCapableDocstore = DocstoreService & {
  getDocsByIds?: (
    spaceId: string,
    docIds: string[],
  ) => Promise<DocResponseDto[]>;
};

function getLru(
  cache: Map<string, CachedDocSymbols>,
  key: string,
): CachedDocSymbols | undefined {
  const hit = cache.get(key);
  if (hit !== undefined) {
    cache.delete(key);
    cache.set(key, hit);
  }
  return hit;
}

function putLru(
  cache: Map<string, CachedDocSymbols>,
  max: number,
  key: string,
  val: CachedDocSymbols,
): void {
  if (cache.has(key)) cache.delete(key);
  else if (cache.size >= max) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(key, val);
}

function buildNodeCacheKey(
  node: PageNodeEntity,
  relPath: string,
): string | null {
  if (!node.hash && node.rev === null) return null;
  return `${node.docId || node.id}:${relPath}:${node.hash ?? ''}:${node.rev ?? 0}:${node.sizeBytes}`;
}

async function hydrateCachedProjectSymbols(
  ctx: ProjectSymbolsContext,
  docSymbolsCache: Map<string, CachedDocSymbols>,
  maxCacheEntries: number,
  spaceId: string,
  pageId?: string,
  preloadedNodes?: PageNodeEntity[],
) {
  const rawNodes =
    preloadedNodes ?? (await ctx.repository.getAllNodes(spaceId, pageId));
  const nodes = pageId
    ? filterRecordsByPageScope(rawNodes, pageId, spaceId)
    : rawNodes;

  const docNodes = nodes.filter((n) => n.isDoc());
  const symbolsByPath = new Map<string, CachedDocSymbols>();
  const symbolsByDocId = new Map<
    string,
    { relPath: string; symbols: CachedDocSymbols }
  >();
  const misses: Array<{
    node: PageNodeEntity;
    relPath: string;
    cacheKey: string | null;
  }> = [];

  for (const node of docNodes) {
    const relPath = NodePathVo.toRelative(node.path);
    const cacheKey = buildNodeCacheKey(node, relPath);
    const cached = cacheKey ? getLru(docSymbolsCache, cacheKey) : undefined;
    if (cached) {
      symbolsByPath.set(relPath, cached);
      symbolsByDocId.set(node.docId || node.id, { relPath, symbols: cached });
      symbolsByDocId.set(node.id, { relPath, symbols: cached });
    } else {
      misses.push({ node, relPath, cacheKey });
    }
  }

  let rootNode = nodes.find((n) => n.isRootDoc) ?? null;
  const needsRootDetection = !rootNode && nodes.some((n) => n.canBeRootDoc());
  if (misses.length === 0 && !needsRootDetection && docNodes.length > 0) {
    return {
      nodes,
      rootDocPath: rootNode ? NodePathVo.toRelative(rootNode.path) : null,
      symbolsByPath,
      symbolsByDocId,
    };
  }

  const docstore = ctx.docstoreService as BatchCapableDocstore | undefined;
  let fetchedDocs: DocResponseDto[] = [];
  let loadedFullCollection = false;

  if (docstore) {
    const canFetchTargeted =
      !needsRootDetection &&
      docNodes.length > 0 &&
      misses.length > 0 &&
      misses.every((m) => Boolean(m.node.docId));
    const missDocIds = canFetchTargeted
      ? Array.from(new Set(misses.map((m) => m.node.docId!)))
      : [];

    if (canFetchTargeted && typeof docstore.getDocsByIds === 'function') {
      fetchedDocs = await Promise.resolve(
        docstore.getDocsByIds(spaceId, missDocIds),
      ).catch(() => []);
    } else if (
      canFetchTargeted &&
      misses.length < docNodes.length &&
      typeof docstore.getDoc === 'function'
    ) {
      const partial = await mapWithConcurrency(missDocIds, 8, (id) =>
        Promise.resolve(docstore.getDoc(spaceId, id)).catch(() => null),
      );
      fetchedDocs = partial.filter((d): d is DocResponseDto => Boolean(d));
      if (
        fetchedDocs.length === 0 &&
        typeof docstore.getAllDocs === 'function'
      ) {
        const raw = await docstore.getAllDocs(spaceId, pageId).catch(() => []);
        fetchedDocs = pageId
          ? filterRecordsByPageScope(raw, pageId, spaceId)
          : raw;
        loadedFullCollection = true;
      }
    } else if (typeof docstore.getAllDocs === 'function') {
      const raw = await docstore.getAllDocs(spaceId, pageId).catch(() => []);
      fetchedDocs = pageId
        ? filterRecordsByPageScope(raw, pageId, spaceId)
        : raw;
      loadedFullCollection = true;
    }
  }

  const linesByIdOrPath = new Map<string, string[]>();
  const docTagByIdOrPath = new Map<string, string>();
  for (const d of fetchedDocs) {
    const dId = d.id;
    const tag = d.hash ? `${d.hash}:${d.rev ?? 0}:${d.sizeBytes ?? 0}` : '';
    if (dId && Array.isArray(d.lines)) {
      linesByIdOrPath.set(dId, d.lines);
      if (tag) docTagByIdOrPath.set(dId, tag);
    }
    if (d.path && Array.isArray(d.lines)) {
      const cleanPath = NodePathVo.toRelative(d.path);
      if (!linesByIdOrPath.has(cleanPath))
        linesByIdOrPath.set(cleanPath, d.lines);
      if (tag && !docTagByIdOrPath.has(cleanPath))
        docTagByIdOrPath.set(cleanPath, tag);
    }
  }

  if (needsRootDetection) {
    rootNode = await ctx
      .autoDetectRootDoc(spaceId, linesByIdOrPath, nodes, pageId)
      .catch(() => null);
  }

  for (const { node, relPath, cacheKey } of misses) {
    const docKey = node.docId || node.id;
    const lines =
      (node.docId ? linesByIdOrPath.get(node.docId) : undefined) ||
      linesByIdOrPath.get(node.id) ||
      linesByIdOrPath.get(relPath);
    if (!lines) continue;

    const fallbackTag =
      (node.docId ? docTagByIdOrPath.get(node.docId) : undefined) ||
      docTagByIdOrPath.get(relPath) ||
      `${lines.length}:${lines[0]?.length ?? 0}:${lines[lines.length - 1] ?? ''}`;
    const effectiveKey = cacheKey || `${docKey}:${relPath}:${fallbackTag}`;
    const hit = getLru(docSymbolsCache, effectiveKey);
    const symbols = hit ?? extractSingleDocSymbols(relPath, lines);
    if (!hit) putLru(docSymbolsCache, maxCacheEntries, effectiveKey, symbols);

    symbolsByPath.set(relPath, symbols);
    symbolsByDocId.set(docKey, { relPath, symbols });
    symbolsByDocId.set(node.id, { relPath, symbols });
  }

  if (loadedFullCollection) {
    for (const d of fetchedDocs) {
      const relPath = NodePathVo.toRelative(d.path || '');
      if (!relPath || !Array.isArray(d.lines) || symbolsByPath.has(relPath))
        continue;
      const dId = d.id || relPath;
      const tag =
        docTagByIdOrPath.get(dId) ||
        `${d.lines.length}:${d.lines[0]?.length ?? 0}:${d.lines[d.lines.length - 1] ?? ''}`;
      const key = `${dId}:${relPath}:${tag}`;
      const hit = getLru(docSymbolsCache, key);
      const symbols = hit ?? extractSingleDocSymbols(relPath, d.lines);
      if (!hit) putLru(docSymbolsCache, maxCacheEntries, key, symbols);
      symbolsByPath.set(relPath, symbols);
      symbolsByDocId.set(dId, { relPath, symbols });
    }
  }

  return {
    nodes,
    rootDocPath: rootNode ? NodePathVo.toRelative(rootNode.path) : null,
    symbolsByPath,
    symbolsByDocId,
  };
}

export async function getProjectSymbolsHelper(
  ctx: ProjectSymbolsContext,
  docSymbolsCache: Map<string, CachedDocSymbols>,
  maxCacheEntries: number,
  spaceId: string,
  pageId?: string,
  preloadedNodes?: PageNodeEntity[],
): Promise<ProjectSymbolsResponseDto> {
  const { nodes, rootDocPath, symbolsByPath } =
    await hydrateCachedProjectSymbols(
      ctx,
      docSymbolsCache,
      maxCacheEntries,
      spaceId,
      pageId,
      preloadedNodes,
    );

  const labelsMap = new Map<string, ProjectSymbolLabelDto>();
  const citationsMap = new Map<string, ProjectSymbolCitationDto>();
  const commandsMap = new Map<string, ProjectSymbolCommandDto>();
  const envsMap = new Map<string, ProjectSymbolEnvironmentDto>();
  const packagesMap = new Map<string, ProjectSymbolPackageDto>();
  const bibliographiesSet = new Set<string>();
  const includedFilesSet = new Set<string>();
  const imageFilesSet = new Set<string>();
  const allFilesSet = new Set<string>(symbolsByPath.keys());
  const outline: ProjectSymbolOutlineDto[] = [];

  for (const node of nodes) {
    if (node.isFolder()) continue;
    const relPath = NodePathVo.toRelative(node.path);
    if (!relPath) continue;
    allFilesSet.add(relPath);
    if (IMAGE_EXT_RE.test(relPath)) imageFilesSet.add(relPath);
    if (relPath.toLowerCase().endsWith('.bib')) bibliographiesSet.add(relPath);
  }

  for (const cached of symbolsByPath.values()) {
    for (const lbl of cached.labels)
      if (!labelsMap.has(lbl.key)) labelsMap.set(lbl.key, lbl);
    for (const cit of cached.citations) {
      if (cit.type !== 'bibitem' || !citationsMap.has(cit.key))
        citationsMap.set(cit.key, cit);
    }
    for (const cmd of cached.customCommands) {
      if (
        cmd.signature === cmd.name &&
        !cmd.expansion &&
        commandsMap.has(cmd.name)
      )
        continue;
      commandsMap.set(cmd.name, cmd);
    }
    for (const env of cached.customEnvironments) envsMap.set(env.name, env);
    for (const pkg of cached.packages)
      if (!packagesMap.has(pkg.name)) packagesMap.set(pkg.name, pkg);
    for (const bib of cached.bibliographies) bibliographiesSet.add(bib);
    for (const inc of cached.includedFiles) includedFilesSet.add(inc);
    outline.push(...cached.outline);
  }

  const imageFiles = Array.from(imageFilesSet);
  return {
    rootDocPath,
    labels: Array.from(labelsMap.values()),
    citations: Array.from(citationsMap.values()),
    customCommands: Array.from(commandsMap.values()),
    customEnvironments: Array.from(envsMap.values()),
    packages: Array.from(packagesMap.values()),
    bibliographies: Array.from(bibliographiesSet),
    includedFiles: Array.from(includedFilesSet),
    imageFiles,
    files: Array.from(allFilesSet),
    images: imageFiles,
    outline,
  };
}

export async function getProjectOutlineHelper(
  ctx: ProjectSymbolsContext,
  spaceId: string,
  options?: { filePath?: string; docId?: string; content?: string },
  pageId?: string,
  docSymbolsCache: Map<string, CachedDocSymbols> = DEFAULT_OUTLINE_CACHE,
  maxCacheEntries: number = DEFAULT_MAX_CACHE,
): Promise<{
  rootDocPath: string | null;
  entries: LatexOutlineEntryDto[];
  tree: LatexOutlineEntryDto[];
}> {
  if (options?.content !== undefined) {
    const targetFile = options.filePath || 'main.tex';
    const entries = LatexOutlineExtractor.extractFromContent(
      options.content,
      targetFile,
    );
    return {
      rootDocPath: targetFile,
      entries,
      tree: LatexOutlineExtractor.buildOutlineTree(entries),
    };
  }

  const { rootDocPath, symbolsByPath, symbolsByDocId } =
    await hydrateCachedProjectSymbols(
      ctx,
      docSymbolsCache,
      maxCacheEntries,
      spaceId,
      pageId,
    );

  if (options?.docId) {
    const matched = symbolsByDocId.get(options.docId);
    if (matched) {
      const entries = matched.symbols.outlineEntries;
      return {
        rootDocPath,
        entries,
        tree: LatexOutlineExtractor.buildOutlineTree(entries),
      };
    }
  }

  if (options?.filePath) {
    const cleanFilter = NodePathVo.toRelative(options.filePath);
    let matched = symbolsByPath.get(cleanFilter);
    if (!matched) {
      const suffix = `/${cleanFilter}`;
      for (const [k, v] of symbolsByPath.entries()) {
        if (k === cleanFilter || k.endsWith(suffix)) {
          matched = v;
          break;
        }
      }
    }
    const entries = matched ? matched.outlineEntries : [];
    return {
      rootDocPath,
      entries,
      tree: LatexOutlineExtractor.buildOutlineTree(entries),
    };
  }

  const allEntries: LatexOutlineEntryDto[] = [];
  for (const [relPath, sym] of symbolsByPath.entries()) {
    if (relPath.toLowerCase().endsWith('.tex'))
      allEntries.push(...sym.outlineEntries);
  }
  return {
    rootDocPath,
    entries: allEntries,
    tree: LatexOutlineExtractor.buildOutlineTree(allEntries),
  };
}
