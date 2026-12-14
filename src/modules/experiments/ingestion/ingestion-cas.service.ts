import * as crypto from 'node:crypto';
import { BadRequestException } from '@nestjs/common';
import type { IFilesPort } from '@/modules/files/types/files.type';
import {
  ARTIFACT_KINDS,
  type ArtifactKind,
  type ArtifactRole,
  type ArtifactStage,
  inferArtifactExtension,
  inferArtifactStem,
  isBlockedArtifactExtension,
  normalizeArtifactSha256,
  sanitizeArtifactFilename,
} from '../core/types/experiments.type';
import { assertRunNotFrozen } from '../runs/run-mutation.service';
import type { RunService } from '../runs/run.service';
import type { IngestionRepository } from './ingestion.repository';

const ARTIFACT_BLOB_OWNER_TYPE = 'experiment_artifact';
const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024;

export interface IngestionCasDeps {
  readonly spaceId: string;
  readonly userId: string;
  readonly runService: RunService;
  readonly ingestionRepo?: IngestionRepository;
  readonly filesPort?: IFilesPort;
}

function parseArtifactKind(raw: string | undefined): ArtifactKind {
  if (raw && (ARTIFACT_KINDS as readonly string[]).includes(raw)) {
    return raw as ArtifactKind;
  }
  return 'checkpoint';
}

async function persistIngestedBlob(
  deps: Required<Pick<IngestionCasDeps, 'ingestionRepo' | 'filesPort'>>,
  params: {
    spaceId: string;
    userId: string;
    blobId: string;
    filename: string;
    mimeType: string;
    sizeBytes: bigint;
    sha256: string;
    kind: ArtifactKind;
    name?: string;
    version?: string;
    format?: string;
    stage?: ArtifactStage;
    description?: string;
    runId?: string;
    role?: ArtifactRole;
    isDeduplicated: boolean;
  },
) {
  const stem = inferArtifactStem(params.filename);
  const ext = inferArtifactExtension(params.filename);
  const fileNodeId = crypto.randomUUID();
  const cleanRunId = params.runId?.trim() || null;
  const role: ArtifactRole = params.role ?? 'output';

  const artifact = await deps.ingestionRepo.persistUploadedArtifact({
    spaceId: params.spaceId,
    userId: params.userId,
    fileNodeId,
    blobId: params.blobId,
    filename: params.filename,
    mimeType: params.mimeType,
    sizeBytes: params.sizeBytes,
    sha256: params.sha256,
    kind: params.kind,
    name: params.name?.trim() || stem || 'artifact',
    version: params.version?.trim() || 'v1',
    format: params.format?.trim() || ext,
    stage: params.stage,
    description: params.description ?? null,
    runId: cleanRunId,
    role,
  });

  if (typeof deps.filesPort.detachBlobRef === 'function') {
    await deps.filesPort.detachBlobRef(ARTIFACT_BLOB_OWNER_TYPE, artifact.id);
  }
  await deps.filesPort.attachBlobRef({
    blobId: params.blobId,
    spaceId: params.spaceId,
    ownerType: ARTIFACT_BLOB_OWNER_TYPE,
    ownerId: artifact.id,
    sizeBytes: params.sizeBytes,
  });

  return {
    id: artifact.id,
    spaceId: artifact.spaceId,
    fileNodeId,
    kind: artifact.kind,
    name: artifact.name,
    version: artifact.version,
    format: artifact.format,
    sizeBytes: Number(params.sizeBytes),
    sha256: params.sha256,
    isDeduplicated: params.isDeduplicated,
    linkedRunId: cleanRunId,
    role: cleanRunId ? role : null,
  };
}

export async function presignIngestedArtifact(
  deps: IngestionCasDeps,
  payload: {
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
  },
) {
  if (!deps.filesPort || !deps.ingestionRepo) {
    throw new BadRequestException('CAS storage port is not configured');
  }
  const cas = { filesPort: deps.filesPort, ingestionRepo: deps.ingestionRepo };
  const cleanFilename = sanitizeArtifactFilename(payload.filename);
  if (isBlockedArtifactExtension(cleanFilename)) {
    throw new BadRequestException(
      'Artifact filename extension is prohibited for security reasons',
    );
  }
  if (payload.runId) {
    const run = await deps.runService.getById(deps.spaceId, payload.runId);
    assertRunNotFrozen(run, 'attaching artifacts');
  }

  const mimeType = payload.mimeType?.trim() || 'application/octet-stream';
  const sha256 = normalizeArtifactSha256(payload.sha256);

  if (sha256) {
    const existing =
      typeof cas.ingestionRepo.findExistingCasBlobInSpace === 'function'
        ? await cas.ingestionRepo.findExistingCasBlobInSpace(
            deps.spaceId,
            sha256,
          )
        : null;
    if (
      existing &&
      (existing.status === undefined || existing.status === 'READY')
    ) {
      await cas.filesPort.acquireBlob(existing.id);
      const artifact = await persistIngestedBlob(cas, {
        ...payload,
        filename: cleanFilename,
        spaceId: deps.spaceId,
        userId: deps.userId,
        blobId: existing.id,
        mimeType: existing.mimeType || mimeType,
        sizeBytes: existing.sizeBytes,
        sha256,
        isDeduplicated: true,
      });
      return { deduplicated: true, mode: 'instant_cas' as const, artifact };
    }
  }

  if (payload.sizeBytes > MULTIPART_THRESHOLD_BYTES) {
    const init = await cas.filesPort.initiateMultipart({
      userId: deps.userId,
      spaceId: deps.spaceId,
      filename: payload.filename,
      mimeType,
      totalSize: payload.sizeBytes,
      expectedHash: sha256,
    });
    if (init.deduplicated && init.blob) {
      const artifact = await persistIngestedBlob(cas, {
        ...payload,
        spaceId: deps.spaceId,
        userId: deps.userId,
        blobId: init.blob.id,
        filename: init.cleanFilename,
        mimeType: init.blob.mimeType || mimeType,
        sizeBytes: init.blob.sizeBytes,
        sha256: init.blob.contentHashHex || sha256 || '',
        isDeduplicated: true,
      });
      return { deduplicated: true, mode: 'instant_cas' as const, artifact };
    }
    const partNumbers = Array.from(
      { length: init.totalParts },
      (_, idx) => idx + 1,
    );
    const parts = await cas.filesPort.presignMultipartParts(
      init.sessionId,
      partNumbers,
      { userId: deps.userId, spaceId: deps.spaceId },
    );
    return {
      deduplicated: false,
      mode: 'multipart' as const,
      sessionId: init.sessionId,
      uploadId: init.uploadId,
      storageKey: init.storageKey,
      partSize: init.partSize,
      totalParts: init.totalParts,
      parts,
    };
  }

  const presigned = await cas.filesPort.presignUpload({
    userId: deps.userId,
    spaceId: deps.spaceId,
    filename: payload.filename,
    mimeType,
    sizeBytes: payload.sizeBytes,
    contentHash: sha256,
  });
  if (presigned.deduplicated && presigned.blob) {
    const artifact = await persistIngestedBlob(cas, {
      ...payload,
      spaceId: deps.spaceId,
      userId: deps.userId,
      blobId: presigned.blob.id,
      filename: presigned.cleanFilename,
      mimeType: presigned.blob.mimeType || mimeType,
      sizeBytes: presigned.blob.sizeBytes,
      sha256: presigned.blob.contentHashHex || sha256 || '',
      isDeduplicated: true,
    });
    return { deduplicated: true, mode: 'instant_cas' as const, artifact };
  }

  return {
    deduplicated: false,
    mode: 'single' as const,
    storageKey: presigned.storageKey,
    uploadUrl: presigned.uploadUrl ?? null,
    expiresIn: presigned.expiresIn,
  };
}

export async function completeIngestedArtifact(
  deps: IngestionCasDeps,
  payload: {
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
  },
) {
  if (!deps.filesPort || !deps.ingestionRepo) {
    throw new BadRequestException('CAS storage port is not configured');
  }
  const cas = { filesPort: deps.filesPort, ingestionRepo: deps.ingestionRepo };
  const cleanFilename = sanitizeArtifactFilename(payload.filename);
  if (isBlockedArtifactExtension(cleanFilename)) {
    throw new BadRequestException(
      'Artifact filename extension is prohibited for security reasons',
    );
  }
  if (payload.runId) {
    const run = await deps.runService.getById(deps.spaceId, payload.runId);
    assertRunNotFrozen(run, 'attaching artifacts');
  }

  const mimeType = payload.mimeType?.trim() || 'application/octet-stream';
  const sha256 = normalizeArtifactSha256(payload.sha256);

  if (payload.mode === 'multipart') {
    if (!payload.sessionId || !payload.parts || payload.parts.length === 0) {
      throw new BadRequestException(
        'Multipart completion requires sessionId and uploaded parts',
      );
    }
    const done = await cas.filesPort.completeMultipart({
      sessionId: payload.sessionId,
      parts: payload.parts.map((p) => ({
        partNumber: p.partNumber,
        eTag: p.etag,
      })),
      actor: { userId: deps.userId, spaceId: deps.spaceId },
    });
    return persistIngestedBlob(cas, {
      ...payload,
      spaceId: deps.spaceId,
      userId: deps.userId,
      blobId: done.blobId,
      filename: done.filename,
      mimeType: done.mimeType || mimeType,
      sizeBytes: done.blob.sizeBytes,
      sha256:
        (done.blob.checksumVerified ? done.blob.contentHashHex : undefined) ||
        sha256 ||
        done.blob.contentHashHex ||
        '',
      isDeduplicated: done.isDeduplicated,
    });
  }

  if (!payload.storageKey) {
    throw new BadRequestException(
      'Single presigned completion requires storageKey',
    );
  }
  const done = await cas.filesPort.completePresignedUpload({
    userId: deps.userId,
    spaceId: deps.spaceId,
    storageKey: payload.storageKey,
    filename: payload.filename,
    sizeBytes: payload.sizeBytes,
    mimeType,
    contentHash: sha256,
  });
  return persistIngestedBlob(cas, {
    ...payload,
    spaceId: deps.spaceId,
    userId: deps.userId,
    blobId: done.blobId,
    filename: done.cleanFilename,
    mimeType: done.mimeType || mimeType,
    sizeBytes: done.sizeBytes,
    sha256:
      (done.blob.checksumVerified ? done.blob.contentHashHex : undefined) ||
      sha256 ||
      done.blob.contentHashHex ||
      '',
    isDeduplicated: done.isDeduplicated,
  });
}

export async function uploadIngestedArtifactBuffer(
  deps: IngestionCasDeps,
  input: {
    buffer: Buffer;
    filename: string;
    mimeType: string;
    fields: Record<string, string>;
  },
) {
  if (!deps.filesPort || !deps.ingestionRepo) {
    throw new BadRequestException(
      'Binary CAS artifact storage is not configured',
    );
  }
  const cas = { filesPort: deps.filesPort, ingestionRepo: deps.ingestionRepo };

  const cleanFilename = sanitizeArtifactFilename(input.filename);
  if (isBlockedArtifactExtension(cleanFilename)) {
    throw new BadRequestException(
      'Artifact filename extension is prohibited for security reasons',
    );
  }
  const cleanRunId = input.fields.runId?.trim() || null;
  if (cleanRunId) {
    const run = await deps.runService.getById(deps.spaceId, cleanRunId);
    assertRunNotFrozen(run, 'attaching artifacts');
  }

  const kind = parseArtifactKind(input.fields.kind?.trim());
  const role: ArtifactRole =
    input.fields.role?.trim() === 'input' ? 'input' : 'output';
  const sha256 = crypto.createHash('sha256').update(input.buffer).digest('hex');
  const tempId = crypto.randomUUID();

  const uploaded = await cas.filesPort.uploadFile({
    userId: deps.userId,
    filename: cleanFilename,
    buffer: input.buffer,
    mimeType: input.mimeType,
    spaceId: deps.spaceId,
    ownerType: 'storage_file',
    ownerId: tempId,
  });

  const result = await persistIngestedBlob(cas, {
    spaceId: deps.spaceId,
    userId: deps.userId,
    blobId: uploaded.blobId,
    filename: uploaded.filename,
    mimeType: uploaded.mimeType,
    sizeBytes: BigInt(uploaded.size),
    sha256,
    kind,
    name: input.fields.name,
    version: input.fields.version,
    format: input.fields.format,
    description: input.fields.description,
    runId: cleanRunId ?? undefined,
    role,
    isDeduplicated: uploaded.isDeduplicated,
  });
  if (typeof cas.filesPort.detachBlobRef === 'function') {
    await cas.filesPort.detachBlobRef('storage_file', tempId);
  }
  return result;
}
