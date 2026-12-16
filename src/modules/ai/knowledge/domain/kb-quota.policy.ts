import { Permission } from '@/modules/identity/authz/domain/permission.enum';
import { roleHasPermission } from '@/modules/identity/authz/domain/permission.matrix';
import type { Role } from '@/modules/identity/authz/domain/role.enum';
import type { ProjectMemberRole } from '../../access/types/access.type';

export const EMBEDDING_DIMENSIONS = 1024;
export const FLOAT32_BYTES = 4;
export const DENSE_VECTOR_BYTES = EMBEDDING_DIMENSIONS * FLOAT32_BYTES; // 4,096 B
export const HNSW_M_EDGES = 16;
// Bidirectional level-0 links (2 * 16 = 32 uint32 = 128B) * 1.25 multi-layer overhead = 160B
export const HNSW_GRAPH_BYTES = 160;
export const SPARSE_AVG_UNIQUE_TERMS = 96;
// 96 unique terms * 8B (uint32 index + float32 weight) * 2 posting factor = 1,536B
export const SPARSE_BM25_BYTES = 1536;
export const POINT_PAYLOAD_INDEX_RAM_BYTES = 352;
export const QDRANT_RAM_BYTES_PER_CHUNK =
  DENSE_VECTOR_BYTES +
  HNSW_GRAPH_BYTES +
  SPARSE_BM25_BYTES +
  POINT_PAYLOAD_INDEX_RAM_BYTES; // 6,144 B (6.0 KiB/chunk)

export const CHUNK_SIZE_TOKENS = 384;
export const CHUNK_OVERLAP_TOKENS = 48;
export const NET_TOKENS_PER_CHUNK = CHUNK_SIZE_TOKENS - CHUNK_OVERLAP_TOKENS; // 336 tokens
export const UTF8_BYTES_PER_TOKEN = 4;
export const NET_TEXT_BYTES_PER_CHUNK =
  NET_TOKENS_PER_CHUNK * UTF8_BYTES_PER_TOKEN; // 1,344 B

export const MEAN_PAPER_TOKENS = 14 * 750; // 10,500 tokens (~14 pages)
export const MEAN_CHUNKS_PER_DOCUMENT = Math.ceil(
  MEAN_PAPER_TOKENS / NET_TOKENS_PER_CHUNK,
); // 32 chunks/doc

export const VECTOR_RAM_TO_STORAGE_RATIO = 0.03; // 3% of storage quota budgeted for Qdrant RAM
export const MIN_SPACE_VECTOR_RAM_BYTES = 24 * 1024 * 1024; // 24 MiB (4,096 chunks / 128 docs)
export const MAX_SPACE_VECTOR_RAM_BYTES = 768 * 1024 * 1024; // 768 MiB (131,072 chunks / 4,096 docs)

export const MAX_SINGLE_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MiB (matches AI IngestionConfig)
export const MAX_CHAT_SESSION_FILES = 20;
export const MAX_ACTIVE_TURN_FILES = 8;

const SUPPORTED_RASTER_IMAGE_MIMES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
]);
const SUPPORTED_RASTER_IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif)$/i;
const PLAIN_TEXT_MIME_PREFIXES = ['text/'];
const PLAIN_TEXT_MIMES = new Set([
  'application/json',
  'application/x-markdown',
  'application/x-tex',
]);
const PLAIN_TEXT_EXT_RE = /\.(?:txt|md|markdown|csv|json|tex)$/i;

export interface SpaceKnowledgeQuotaPolicy {
  maxVectorRamBytes: number;
  maxKbChunks: number;
  maxKbDocuments: number;
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export function computeSpaceKnowledgeQuota(
  storageMaxBytes: number,
): SpaceKnowledgeQuotaPolicy {
  const safeStorage =
    Number.isFinite(storageMaxBytes) && storageMaxBytes > 0
      ? storageMaxBytes
      : 0;
  const proportionalRam = Math.floor(safeStorage * VECTOR_RAM_TO_STORAGE_RATIO);
  const maxVectorRamBytes = clampNumber(
    proportionalRam,
    MIN_SPACE_VECTOR_RAM_BYTES,
    MAX_SPACE_VECTOR_RAM_BYTES,
  );
  const maxKbChunks = Math.floor(
    maxVectorRamBytes / QDRANT_RAM_BYTES_PER_CHUNK,
  );
  const maxKbDocuments = Math.floor(maxKbChunks / MEAN_CHUNKS_PER_DOCUMENT);
  return {
    maxVectorRamBytes,
    maxKbChunks,
    maxKbDocuments,
  };
}

export function isPlainTextDocument(
  mimeType?: string | null,
  filename?: string | null,
): boolean {
  const mime = (mimeType ?? '').trim().toLowerCase();
  const name = (filename ?? '').trim().toLowerCase();
  if (
    PLAIN_TEXT_MIME_PREFIXES.some((prefix) => mime.startsWith(prefix)) ||
    PLAIN_TEXT_MIMES.has(mime)
  ) {
    return true;
  }
  return PLAIN_TEXT_EXT_RE.test(name);
}

export function isSupportedImageUpload(
  filename?: string | null,
  mimeType?: string | null,
): boolean {
  const mime = (mimeType ?? '').trim().toLowerCase();
  if (mime.startsWith('image/')) {
    return SUPPORTED_RASTER_IMAGE_MIMES.has(mime);
  }
  return SUPPORTED_RASTER_IMAGE_EXT_RE.test((filename ?? '').trim());
}

export function estimateDocumentChunks(
  sizeBytes: number,
  mimeType?: string | null,
  filename?: string | null,
): number {
  if (!Number.isFinite(sizeBytes) || sizeBytes <= 0) return 1;
  if (isPlainTextDocument(mimeType, filename)) {
    return Math.max(1, Math.ceil(sizeBytes / NET_TEXT_BYTES_PER_CHUNK));
  }
  // Binary containers (.pdf / .docx): conservative 5% text-to-binary density
  return Math.max(
    1,
    Math.min(1000, Math.ceil((sizeBytes * 0.05) / NET_TEXT_BYTES_PER_CHUNK)),
  );
}

export function isSharedKbMetadata(meta: Record<string, unknown>): boolean {
  const status = typeof meta.ragStatus === 'string' ? meta.ragStatus : '';
  if (status === 'indexed') return true;
  if (status === 'ephemeral' || status === 'media') return false;
  return typeof meta.ragDocId === 'string' && meta.ragDocId.trim().length > 0;
}

export function canViewScopedFile(params: {
  isPersonalScope: boolean;
  userId: string;
  fileCreatedById?: string | null;
  isSharedKb: boolean;
}): boolean {
  if (params.isPersonalScope || params.isSharedKb) return true;
  return Boolean(
    params.fileCreatedById && params.fileCreatedById === params.userId,
  );
}

export function canManageProjectKb(params: {
  isPersonalScope: boolean;
  projectRole?: ProjectMemberRole | null;
  userId: string;
  fileCreatedById?: string | null;
}): boolean {
  if (params.isPersonalScope) return true;
  if (!params.projectRole) return false;
  if (
    roleHasPermission(params.projectRole as Role, Permission.AI_MANAGE_PROMPTS)
  ) {
    return true;
  }
  if (roleHasPermission(params.projectRole as Role, Permission.FILE_UPLOAD)) {
    return Boolean(
      params.fileCreatedById && params.fileCreatedById === params.userId,
    );
  }
  return false;
}

export function canDeleteScopedFile(params: {
  isPersonalScope: boolean;
  projectRole?: ProjectMemberRole | null;
  userId: string;
  fileCreatedById?: string | null;
  isSharedKb: boolean;
}): boolean {
  if (params.isPersonalScope) return true;
  if (!params.isSharedKb) {
    return Boolean(
      params.fileCreatedById && params.fileCreatedById === params.userId,
    );
  }
  return canManageProjectKb({
    isPersonalScope: false,
    projectRole: params.projectRole,
    userId: params.userId,
    fileCreatedById: params.fileCreatedById,
  });
}
