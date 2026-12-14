import {
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactStage,
  inferArtifactExtension,
  inferArtifactStem,
  isBlockedArtifactExtension,
  normalizeArtifactSha256,
  sanitizeArtifactFilename,
} from '../../core/types/experiments.type';

export {
  inferArtifactExtension,
  inferArtifactStem,
  isBlockedArtifactExtension,
  normalizeArtifactSha256,
  sanitizeArtifactFilename,
};

export const ARTIFACT_BLOB_OWNER_TYPE = 'experiment_artifact';
export const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024;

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

export function blobHashToHex(
  contentHash: Uint8Array | null | undefined,
): string | null {
  if (!contentHash || contentHash.byteLength === 0) return null;
  return Buffer.from(contentHash).toString('hex');
}

export function serializeArtifactRow<T extends { sizeBytes: bigint }>(
  row: T,
): Omit<T, 'sizeBytes'> & { sizeBytes: number } {
  return {
    ...row,
    sizeBytes: Number(row.sizeBytes),
  };
}
