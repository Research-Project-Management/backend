import type {
  ArtifactKind,
  ArtifactRole,
  ArtifactStage,
} from '../../core/types/experiments.type';

export const ARTIFACT_BLOB_OWNER_TYPE = 'experiment_artifact';
export const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024;
const SHA256_HEX_RE = /^[a-f0-9]{64}$/i;

export interface PresignArtifactInput {
  spaceId: string;
  userId: string;
  filename: string;
  mimeType?: string;
  sizeBytes: number;
  sha256?: string;
  kind: ArtifactKind;
  name?: string;
  version?: string;
  format?: string;
  stage?: ArtifactStage;
  description?: string;
  runId?: string;
  role?: ArtifactRole;
}

export interface CompleteArtifactInput {
  spaceId: string;
  userId: string;
  mode: 'single' | 'multipart';
  storageKey?: string;
  sessionId?: string;
  parts?: ReadonlyArray<{ partNumber: number; etag: string }>;
  filename: string;
  mimeType?: string;
  sizeBytes?: number;
  sha256?: string;
  kind: ArtifactKind;
  name?: string;
  version?: string;
  format?: string;
  stage?: ArtifactStage;
  description?: string;
  runId?: string;
  role?: ArtifactRole;
}

export function inferArtifactExtension(filename: string): string | null {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return null;
  return filename
    .slice(idx + 1)
    .toLowerCase()
    .slice(0, 32);
}

export function inferArtifactStem(filename: string): string {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0) return filename;
  return filename.slice(0, idx);
}

export function normalizeArtifactSha256(
  raw?: string | null,
): string | undefined {
  const trimmed = raw?.trim().toLowerCase();
  return trimmed && SHA256_HEX_RE.test(trimmed) ? trimmed : undefined;
}

export function blobHashToHex(
  contentHash: Uint8Array | null | undefined,
): string | null {
  if (!contentHash || contentHash.byteLength === 0) return null;
  return Array.from(contentHash, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
}

export function serializeArtifactRow<T extends { sizeBytes: bigint }>(
  row: T,
): Omit<T, 'sizeBytes'> & { sizeBytes: number } {
  return {
    ...row,
    sizeBytes: Number(row.sizeBytes),
  };
}
