import {
  BadRequestException,
  ForbiddenException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { getErrorMessage } from '@/core';
import { DEFAULT_STORAGE_QUOTA_BYTES } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import type { ProjectMemberRole } from '../../access/types/access.type';
import type { IAiEnginePort } from '../../engine/engine.port';
import {
  QDRANT_RAM_BYTES_PER_CHUNK,
  MAX_ACTIVE_TURN_FILES,
  MAX_CHAT_SESSION_FILES,
  MAX_SINGLE_UPLOAD_BYTES,
  canManageProjectKb,
  canViewScopedFile,
  computeSpaceKnowledgeQuota,
  estimateDocumentChunks,
  isSharedKbMetadata,
  isSupportedImageUpload,
} from '../domain/kb-quota.policy';
import {
  mapStorageFileToKnowledgeItem,
  readMetadataRecord,
} from '../domain/knowledge.mapper';
import type { KnowledgeRepository } from '../knowledge.repository';
import type {
  KnowledgeDocumentItem,
  KnowledgeQuotaSummary,
} from '../types/knowledge.type';

export async function computeSpaceKbUsage(
  repo: KnowledgeRepository,
  spaceId: string,
): Promise<{ kbDocsUsed: number; kbChunksUsed: number }> {
  const files = await repo.listSpaceFiles(spaceId);
  let kbDocsUsed = 0;
  let kbChunksUsed = 0;

  for (const file of files) {
    const meta = readMetadataRecord(file.metadata);
    if (!isSharedKbMetadata(meta)) continue;
    kbDocsUsed += 1;
    const rawChunks = meta.chunkCount;
    kbChunksUsed +=
      typeof rawChunks === 'number' &&
      Number.isFinite(rawChunks) &&
      rawChunks > 0
        ? Math.trunc(rawChunks)
        : 1;
  }

  return { kbDocsUsed, kbChunksUsed };
}

export async function buildSpaceQuotaSummary(params: {
  spaceId: string;
  isPersonalScope: boolean;
  filesPort?: IFilesPort;
  repo: KnowledgeRepository;
}): Promise<KnowledgeQuotaSummary> {
  const defaultMax = Number(DEFAULT_STORAGE_QUOTA_BYTES);
  const [storageQuota, usage] = await Promise.all([
    params.filesPort?.getQuota
      ? params.filesPort.getQuota(params.spaceId).catch(() => null)
      : Promise.resolve(null),
    computeSpaceKbUsage(params.repo, params.spaceId),
  ]);

  const storageUsedBytes = Number(storageQuota?.usedBytes ?? 0n);
  const storageMaxBytes = Number(storageQuota?.maxBytes ?? BigInt(defaultMax));
  const storageUsagePercent =
    storageMaxBytes > 0
      ? Number(((storageUsedBytes / storageMaxBytes) * 100).toFixed(2))
      : 0;

  const kbPolicy = computeSpaceKnowledgeQuota(storageMaxBytes);
  const kbVectorRamUsedBytes = usage.kbChunksUsed * QDRANT_RAM_BYTES_PER_CHUNK;
  const docPct =
    kbPolicy.maxKbDocuments > 0
      ? (usage.kbDocsUsed / kbPolicy.maxKbDocuments) * 100
      : 0;
  const chunkPct =
    kbPolicy.maxKbChunks > 0
      ? (usage.kbChunksUsed / kbPolicy.maxKbChunks) * 100
      : 0;

  return {
    spaceId: params.spaceId,
    scope: params.isPersonalScope ? 'personal' : 'project',
    storageUsedBytes,
    storageMaxBytes,
    storageUsagePercent,
    kbDocsUsed: usage.kbDocsUsed,
    kbDocsMax: kbPolicy.maxKbDocuments,
    kbChunksUsed: usage.kbChunksUsed,
    kbChunksMax: kbPolicy.maxKbChunks,
    kbVectorRamUsedBytes,
    kbVectorRamMaxBytes: kbPolicy.maxVectorRamBytes,
    kbUsagePercent: Number(Math.max(docPct, chunkPct).toFixed(2)),
    maxSingleUploadBytes: MAX_SINGLE_UPLOAD_BYTES,
    maxChatSessionFiles: MAX_CHAT_SESSION_FILES,
    maxActiveTurnFiles: MAX_ACTIVE_TURN_FILES,
  };
}

export function assertSpaceKbQuotaCapacity(params: {
  summary: KnowledgeQuotaSummary;
  addedDocs: number;
  estimatedChunks: number;
}): void {
  const { summary, addedDocs, estimatedChunks } = params;
  if (summary.kbDocsUsed + addedDocs > summary.kbDocsMax) {
    throw new BadRequestException(
      `Knowledge Base document quota exceeded (${summary.kbDocsUsed}/${summary.kbDocsMax} indexed documents in this space). Remove unused documents from Knowledge Base first.`,
    );
  }
  if (summary.kbChunksUsed + estimatedChunks > summary.kbChunksMax) {
    throw new BadRequestException(
      `Knowledge Base vector quota exceeded (${summary.kbChunksUsed}/${summary.kbChunksMax} chunks; estimated +${estimatedChunks}). Remove unused documents from Knowledge Base or ask in ephemeral Chat mode.`,
    );
  }
}

export async function promoteStoredFileToKb(params: {
  userId: string;
  spaceId: string;
  isPersonalScope: boolean;
  projectRole?: ProjectMemberRole | null;
  docId: string;
  repo: KnowledgeRepository;
  engine: IAiEnginePort;
  filesPort?: IFilesPort;
}): Promise<KnowledgeDocumentItem> {
  const file = await params.repo.findOwnedFileByDocId(
    params.docId,
    params.spaceId,
  );
  if (!file) {
    throw new NotFoundException('Document not found in this space');
  }
  const meta = readMetadataRecord(file.metadata);
  const isSharedKb = isSharedKbMetadata(meta);
  if (
    !canViewScopedFile({
      isPersonalScope: params.isPersonalScope,
      userId: params.userId,
      fileCreatedById: file.createdById,
      isSharedKb,
    })
  ) {
    throw new ForbiddenException('You do not have access to this private file');
  }
  if (
    !canManageProjectKb({
      isPersonalScope: params.isPersonalScope,
      projectRole: params.projectRole,
      userId: params.userId,
      fileCreatedById: file.createdById,
    })
  ) {
    throw new ForbiddenException(
      'Your project role cannot add documents to the shared Knowledge Base',
    );
  }
  if (isSupportedImageUpload(file.filename, file.mimeType)) {
    throw new BadRequestException(
      'Images are stored as chat media and cannot be indexed as Knowledge Base text.',
    );
  }
  if (meta.ragStatus === 'indexed') {
    return mapStorageFileToKnowledgeItem(file);
  }

  const blobId =
    file.blobId ||
    (typeof meta.blobId === 'string' && meta.blobId.trim()
      ? meta.blobId.trim()
      : null);
  if (!blobId || !params.filesPort?.readOwnedFile) {
    throw new BadRequestException(
      'Original physical file is unavailable for Knowledge Base indexing',
    );
  }

  const quotaSummary = await buildSpaceQuotaSummary({
    spaceId: params.spaceId,
    isPersonalScope: params.isPersonalScope,
    filesPort: params.filesPort,
    repo: params.repo,
  });
  assertSpaceKbQuotaCapacity({
    summary: quotaSummary,
    addedDocs: 1,
    estimatedChunks: estimateDocumentChunks(
      Number(file.size),
      file.mimeType,
      file.filename,
    ),
  });

  const owned = await params.filesPort.readOwnedFile({
    fileId: blobId,
    userId: params.userId,
    spaceId: params.spaceId,
  });
  const title =
    typeof meta.title === 'string' && meta.title.trim()
      ? meta.title
      : file.filename;
  const res = await params.engine.ingestDocument({
    spaceId: params.spaceId,
    sourceType: 'file',
    sourceId: blobId,
    fileBuffer: owned.buffer,
    filename: file.filename,
    mimeType: file.mimeType,
    title,
    metadata: {
      user_id: params.userId,
      file_node_id: file.id,
      ...(typeof meta.tags === 'string' ? { tags: meta.tags } : {}),
    },
  });

  if (
    quotaSummary.kbChunksUsed + res.chunks_indexed >
    quotaSummary.kbChunksMax
  ) {
    await params.engine
      .deleteKnowledgeSource(params.spaceId, 'file', res.source_id || blobId)
      .catch(() => undefined);
    throw new BadRequestException(
      `Document exceeds Knowledge Base chunk quota (${res.chunks_indexed} chunks parsed; remaining ${Math.max(0, quotaSummary.kbChunksMax - quotaSummary.kbChunksUsed)}).`,
    );
  }

  const nextMeta = {
    ...meta,
    aiUploaded: true,
    blobId,
    title: res.title || title,
    kind: 'document',
    ragStatus: 'indexed',
    ragDocId: res.source_id || blobId,
    ragIndexedAt: new Date().toISOString(),
    chunkCount: res.chunks_indexed,
    pageCount: res.pages_parsed,
  };
  await params.repo.updateFileMetadata(file.id, nextMeta);
  return mapStorageFileToKnowledgeItem({ ...file, metadata: nextMeta });
}

export async function demoteStoredFileFromKb(params: {
  userId: string;
  spaceId: string;
  isPersonalScope: boolean;
  projectRole?: ProjectMemberRole | null;
  docId: string;
  repo: KnowledgeRepository;
  engine: IAiEnginePort;
  logger: Logger;
}): Promise<KnowledgeDocumentItem> {
  const file = await params.repo.findOwnedFileByDocId(
    params.docId,
    params.spaceId,
  );
  if (!file) {
    throw new NotFoundException('Document not found in this space');
  }
  const meta = readMetadataRecord(file.metadata);
  const isSharedKb = isSharedKbMetadata(meta);
  if (
    !canViewScopedFile({
      isPersonalScope: params.isPersonalScope,
      userId: params.userId,
      fileCreatedById: file.createdById,
      isSharedKb,
    })
  ) {
    throw new ForbiddenException('You do not have access to this private file');
  }
  if (
    !canManageProjectKb({
      isPersonalScope: params.isPersonalScope,
      projectRole: params.projectRole,
      userId: params.userId,
      fileCreatedById: file.createdById,
    })
  ) {
    throw new ForbiddenException(
      'Your project role cannot remove documents from the shared Knowledge Base',
    );
  }
  const sourceId =
    (typeof meta.ragDocId === 'string' && meta.ragDocId.trim()) ||
    file.blobId ||
    file.id;
  const sourceType: 'file' | 'upload' =
    file.blobId || typeof meta.blobId === 'string' ? 'file' : 'upload';

  await params.engine
    .deleteKnowledgeSource(params.spaceId, sourceType, sourceId)
    .catch((err: unknown) => {
      params.logger.warn(
        `KB vector delete failed for ${file.id}: ${getErrorMessage(err)}`,
      );
    });

  const nextMeta: Record<string, unknown> = {
    ...meta,
    ragStatus: 'ephemeral',
    ragDocId: null,
  };
  await params.repo.updateFileMetadata(file.id, nextMeta);
  return mapStorageFileToKnowledgeItem({ ...file, metadata: nextMeta });
}
