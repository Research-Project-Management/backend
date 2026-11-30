/**
 * modules/pages/page/domain/page-clone.planner.ts
 * Pure GoF Prototype planner (zero I/O, zero ORM/framework imports):
 * Computes O(1)-batchable PageDoc & PageFile rows and BFS depth-grouped PageNode batches
 * so parent rows are always inserted before children in O(depth) DB round-trips.
 */

import * as crypto from 'crypto';

export interface ClonePlanInput {
  spaceId: string;
  newPageId: string;
  newPageTitle: string;
  sourceDocs: Array<{
    id: string;
    lastKnownPath: string;
    lines: unknown;
    ranges: unknown;
    hash: string | null;
    sizeBytes: number;
  }>;
  sourceRootDocId: string | null;
  hydratedDocLinesById: ReadonlyMap<string, string[]>;
  sourceFiles: Array<{
    id: string;
    blobId?: string | null;
    lastKnownPath: string;
    mimeType: string;
    sizeBytes: number;
    hash: string;
    storageKey: string;
    bucketName: string;
  }>;
  sourceNodes: Array<{
    id: string;
    parentId: string | null;
    type: 'FOLDER' | 'DOC' | 'FILE';
    name: string;
    path: string;
    depth?: number | null;
    docId: string | null;
    fileId: string | null;
    sortOrder?: number | null;
  }>;
  generateId?: () => string;
}

export interface PlannedClonedDocRow {
  id: string;
  spaceId: string;
  pageId: string;
  lastKnownPath: string;
  lines: string[];
  rev: number;
  version: number;
  ranges: Record<string, unknown>;
  hash: string | null;
  sizeBytes: number;
  inStorage: boolean;
  storageKey: null;
}

export interface PlannedClonedFileRow {
  id: string;
  spaceId: string;
  pageId: string;
  blobId: string | null;
  lastKnownPath: string;
  mimeType: string;
  sizeBytes: number;
  hash: string;
  storageKey: string;
  bucketName: string;
  rev: number;
}

export interface PlannedClonedNodeRow {
  id: string;
  spaceId: string;
  pageId: string;
  parentId: string | null;
  type: 'FOLDER' | 'DOC' | 'FILE';
  name: string;
  path: string;
  depth: number;
  docId: string | null;
  fileId: string | null;
  sortOrder: number;
}

export interface ClonePlanResult {
  clonedRootDocId: string | null;
  docsToCreate: PlannedClonedDocRow[];
  filesToCreate: PlannedClonedFileRow[];
  nodeBatchesByDepth: Map<number, PlannedClonedNodeRow[]>;
  blobIncrements: Map<string, number>;
}

export function buildClonePlan(input: ClonePlanInput): ClonePlanResult {
  const genId = input.generateId ?? (() => crypto.randomUUID());
  const docIdMap = new Map<string, string>();
  const docsToCreate: PlannedClonedDocRow[] = [];
  let clonedRootDocId: string | null = null;

  for (let idx = 0; idx < input.sourceDocs.length; idx++) {
    const doc = input.sourceDocs[idx]!;
    const isRootDoc = input.sourceRootDocId
      ? doc.id === input.sourceRootDocId
      : idx === 0;
    const newDocId = isRootDoc ? input.newPageId : genId();
    docIdMap.set(doc.id, newDocId);
    if (isRootDoc) clonedRootDocId = newDocId;

    const hydratedLines =
      input.hydratedDocLinesById.get(doc.id) ??
      (Array.isArray(doc.lines) ? (doc.lines as string[]) : []);
    const baseRanges =
      doc.ranges && typeof doc.ranges === 'object'
        ? (doc.ranges as Record<string, unknown>)
        : {};
    const clonedRanges = isRootDoc
      ? { ...baseRanges, title: input.newPageTitle }
      : baseRanges;

    docsToCreate.push({
      id: newDocId,
      spaceId: input.spaceId,
      pageId: input.newPageId,
      lastKnownPath: doc.lastKnownPath,
      lines: hydratedLines,
      rev: 1,
      version: 1,
      ranges: clonedRanges,
      hash: doc.hash,
      sizeBytes: doc.sizeBytes,
      inStorage: false,
      storageKey: null,
    });
  }

  const fileIdMap = new Map<string, string>();
  const filesToCreate: PlannedClonedFileRow[] = [];
  const blobIncrements = new Map<string, number>();

  for (const file of input.sourceFiles) {
    const newFileId = genId();
    fileIdMap.set(file.id, newFileId);
    filesToCreate.push({
      id: newFileId,
      spaceId: input.spaceId,
      pageId: input.newPageId,
      blobId: file.blobId ?? null,
      lastKnownPath: file.lastKnownPath,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      hash: file.hash,
      storageKey: file.storageKey,
      bucketName: file.bucketName,
      rev: 0,
    });
    if (file.blobId) {
      blobIncrements.set(
        file.blobId,
        (blobIncrements.get(file.blobId) ?? 0) + 1,
      );
    }
  }

  const orderedNodes = [...input.sourceNodes].sort(
    (a, b) => (a.depth ?? 1) - (b.depth ?? 1),
  );
  const nodeIdMap = new Map<string, string>();
  const nodeBatchesByDepth = new Map<number, PlannedClonedNodeRow[]>();

  for (const node of orderedNodes) {
    const mappedParentId = node.parentId
      ? (nodeIdMap.get(node.parentId) ?? null)
      : null;
    if (node.parentId && !mappedParentId) continue;

    const mappedDocId = node.docId ? (docIdMap.get(node.docId) ?? null) : null;
    const mappedFileId = node.fileId
      ? (fileIdMap.get(node.fileId) ?? null)
      : null;
    if (node.type === 'DOC' && !mappedDocId) continue;
    if (node.type === 'FILE' && !mappedFileId) continue;

    const newNodeId = genId();
    nodeIdMap.set(node.id, newNodeId);
    const depth = Math.max(1, node.depth || 1);
    const batch = nodeBatchesByDepth.get(depth) ?? [];
    batch.push({
      id: newNodeId,
      spaceId: input.spaceId,
      pageId: input.newPageId,
      parentId: mappedParentId,
      type: node.type,
      name: node.name,
      path: node.path,
      depth,
      docId: mappedDocId,
      fileId: mappedFileId,
      sortOrder: node.sortOrder ?? 0,
    });
    nodeBatchesByDepth.set(depth, batch);
  }

  return {
    clonedRootDocId,
    docsToCreate,
    filesToCreate,
    nodeBatchesByDepth,
    blobIncrements,
  };
}
