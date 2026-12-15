import * as crypto from 'node:crypto';
import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type {
  ArtifactKind,
  ArtifactRole,
  ArtifactStage,
  Prisma,
} from '@prisma/client';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { EXPERIMENTS_DOMAIN_EVENTS } from '@/modules/realtime';
import {
  isBlockedArtifactExtension,
  sanitizeArtifactFilename,
} from '../core/types/experiments.type';
import { ArtifactRepository } from './artifact.repository';
import {
  ARTIFACT_BLOB_OWNER_TYPE,
  type CompleteArtifactInput,
  type PresignArtifactInput,
  MULTIPART_THRESHOLD_BYTES,
  blobHashToHex,
  inferArtifactExtension as inferExtension,
  inferArtifactStem as inferStem,
  normalizeArtifactSha256 as normalizeSha256,
  serializeArtifactRow as serializeArtifact,
} from './domain/artifact.domain';

export type { CompleteArtifactInput, PresignArtifactInput };

@Injectable()
export class ArtifactService {
  constructor(
    private readonly repo: ArtifactRepository,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
    @Optional()
    private readonly events?: EventEmitter2,
  ) {}

  async list(spaceId: string, kind?: ArtifactKind, stage?: ArtifactStage) {
    const rows = await this.repo.listBySpace(spaceId, kind, stage);
    return rows.map(serializeArtifact);
  }

  async getById(spaceId: string, id: string) {
    const artifact = await this.repo.findById(spaceId, id);
    if (!artifact) throw new NotFoundException(`Artifact ${id} not found`);
    return serializeArtifact(artifact);
  }

  async create(input: {
    spaceId: string;
    userId: string;
    fileNodeId?: string;
    kind: ArtifactKind;
    name: string;
    version?: string;
    format?: string;
    sizeBytes?: number;
    sha256?: string;
    stage?: ArtifactStage;
    description?: string;
    metadata?: Record<string, unknown>;
  }) {
    let resolvedSize = BigInt(input.sizeBytes ?? 0);
    let resolvedSha = input.sha256 ?? null;
    let resolvedFormat = input.format ?? null;
    let attachedBlobId: string | null = null;

    if (input.fileNodeId) {
      const fileNode = await this.repo.findFileNodeWithBlob(
        input.spaceId,
        input.fileNodeId,
      );
      if (!fileNode) {
        throw new NotFoundException(
          `Uploaded file ${input.fileNodeId} not found in space`,
        );
      }
      resolvedSize = fileNode.size;
      resolvedSha = blobHashToHex(fileNode.blob?.contentHash) ?? resolvedSha;
      resolvedFormat = resolvedFormat ?? inferExtension(fileNode.filename);
      attachedBlobId = fileNode.blobId ?? null;
    }

    const created = await this.repo.create({
      spaceId: input.spaceId,
      createdById: input.userId,
      fileNodeId: input.fileNodeId ?? null,
      kind: input.kind,
      name: input.name.trim(),
      version: input.version?.trim() || 'v1',
      format: resolvedFormat,
      sizeBytes: resolvedSize,
      sha256: resolvedSha,
      stage: input.stage ?? 'staging',
      description: input.description ?? null,
      metadata: (input.metadata ?? {}) as Prisma.InputJsonObject,
    });

    if (attachedBlobId && this.filesPort) {
      await this.filesPort.attachBlobRef({
        blobId: attachedBlobId,
        spaceId: input.spaceId,
        ownerType: ARTIFACT_BLOB_OWNER_TYPE,
        ownerId: created.id,
        sizeBytes: resolvedSize,
      });
    }

    const serialized = serializeArtifact(created);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId: input.spaceId,
      artifactId: created.id,
      action: 'created',
    });
    return serialized;
  }

  private async assertWritableRunInSpace(spaceId: string, runId: string) {
    if (typeof this.repo.findRunInSpace === 'function') {
      const run = await this.repo.findRunInSpace(spaceId, runId);
      if (!run) {
        throw new NotFoundException(`Run ${runId} not found in space`);
      }
      if (run.isFrozen) {
        throw new BadRequestException(
          `Run "${run.name}" is camera-ready frozen and prohibits modifying linked artifacts`,
        );
      }
    }
  }

  private async finalizeBlobArtifact(params: {
    spaceId: string;
    userId: string;
    blobId: string;
    filename: string;
    mimeType: string;
    sizeBytes: bigint;
    sha256: string | null;
    kind: ArtifactKind;
    name?: string;
    version?: string;
    format?: string;
    stage?: ArtifactStage;
    description?: string;
    runId?: string;
    role?: ArtifactRole;
  }) {
    const cleanFilename = sanitizeArtifactFilename(params.filename);
    const cleanRunId = params.runId?.trim() || null;
    if (cleanRunId) {
      await this.assertWritableRunInSpace(params.spaceId, cleanRunId);
    }
    const fileNodeId = crypto.randomUUID();
    const artifact = await this.repo.persistCasArtifact({
      spaceId: params.spaceId,
      userId: params.userId,
      fileNodeId,
      blobId: params.blobId,
      filename: cleanFilename,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      sha256: params.sha256,
      kind: params.kind,
      name: params.name?.trim() || inferStem(cleanFilename) || 'artifact',
      version: params.version?.trim() || 'v1',
      format: params.format?.trim() || inferExtension(cleanFilename),
      stage: params.stage ?? 'staging',
      description: params.description ?? null,
      runId: cleanRunId,
      role: params.role ?? 'output',
    });

    if (this.filesPort) {
      if (typeof this.filesPort.detachBlobRef === 'function') {
        await this.filesPort.detachBlobRef(
          ARTIFACT_BLOB_OWNER_TYPE,
          artifact.id,
        );
      }
      await this.filesPort.attachBlobRef({
        blobId: params.blobId,
        spaceId: params.spaceId,
        ownerType: ARTIFACT_BLOB_OWNER_TYPE,
        ownerId: artifact.id,
        sizeBytes: params.sizeBytes,
      });
    }

    const serialized = serializeArtifact(artifact);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId: params.spaceId,
      artifactId: artifact.id,
      runId: cleanRunId,
      action: 'created',
    });
    return serialized;
  }

  private async assertUploadPreconditions(
    spaceId: string,
    filename: string,
    runId?: string,
  ): Promise<string> {
    if (!this.filesPort) {
      throw new BadRequestException('CAS storage port is not configured');
    }
    const cleanFilename = sanitizeArtifactFilename(filename);
    if (isBlockedArtifactExtension(cleanFilename)) {
      throw new BadRequestException(
        'Artifact filename extension is prohibited for security reasons',
      );
    }
    if (runId?.trim()) {
      await this.assertWritableRunInSpace(spaceId, runId.trim());
    }
    return cleanFilename;
  }

  private async finalizeInputBlob(
    input: PresignArtifactInput | CompleteArtifactInput,
    blob: {
      blobId: string;
      filename: string;
      mimeType: string;
      sizeBytes: bigint;
      sha256: string | null;
    },
  ) {
    return this.finalizeBlobArtifact({
      spaceId: input.spaceId,
      userId: input.userId,
      ...blob,
      kind: input.kind,
      name: input.name,
      version: input.version,
      format: input.format,
      stage: input.stage,
      description: input.description,
      runId: input.runId,
      role: input.role,
    });
  }

  async presignUpload(input: PresignArtifactInput) {
    const cleanFilename = await this.assertUploadPreconditions(
      input.spaceId,
      input.filename,
      input.runId,
    );
    const filesPort = this.filesPort!;
    const mimeType = input.mimeType?.trim() || 'application/octet-stream';
    const sha256 = normalizeSha256(input.sha256);

    if (sha256) {
      const existing =
        typeof this.repo.findExistingCasBlobInSpace === 'function'
          ? await this.repo.findExistingCasBlobInSpace(input.spaceId, sha256)
          : null;
      if (
        existing &&
        (existing.status === undefined || existing.status === 'READY')
      ) {
        await filesPort.acquireBlob(existing.id);
        const artifact = await this.finalizeInputBlob(input, {
          blobId: existing.id,
          filename: cleanFilename,
          mimeType: existing.mimeType || mimeType,
          sizeBytes: existing.sizeBytes,
          sha256,
        });
        return { deduplicated: true, mode: 'instant_cas' as const, artifact };
      }
    }

    if (input.sizeBytes > MULTIPART_THRESHOLD_BYTES) {
      const init = await filesPort.initiateMultipart({
        userId: input.userId,
        spaceId: input.spaceId,
        filename: cleanFilename,
        mimeType,
        totalSize: input.sizeBytes,
        expectedHash: sha256,
      });
      if (init.deduplicated && init.blob) {
        const artifact = await this.finalizeInputBlob(input, {
          blobId: init.blob.id,
          filename: init.cleanFilename,
          mimeType: init.blob.mimeType || mimeType,
          sizeBytes: init.blob.sizeBytes,
          sha256: init.blob.contentHashHex || sha256 || null,
        });
        return { deduplicated: true, mode: 'instant_cas' as const, artifact };
      }

      const partNumbers = Array.from(
        { length: init.totalParts },
        (_, i) => i + 1,
      );
      const parts = await filesPort.presignMultipartParts(
        init.sessionId,
        partNumbers,
        {
          userId: input.userId,
          spaceId: input.spaceId,
        },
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

    const presigned = await filesPort.presignUpload({
      userId: input.userId,
      spaceId: input.spaceId,
      filename: cleanFilename,
      mimeType,
      sizeBytes: input.sizeBytes,
      contentHash: sha256,
    });
    if (presigned.deduplicated && presigned.blob) {
      const artifact = await this.finalizeInputBlob(input, {
        blobId: presigned.blob.id,
        filename: presigned.cleanFilename,
        mimeType: presigned.blob.mimeType || mimeType,
        sizeBytes: presigned.blob.sizeBytes,
        sha256: presigned.blob.contentHashHex || sha256 || null,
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

  async completeUpload(input: CompleteArtifactInput) {
    const cleanFilename = await this.assertUploadPreconditions(
      input.spaceId,
      input.filename,
      input.runId,
    );
    const filesPort = this.filesPort!;
    const sha256 = normalizeSha256(input.sha256);
    const mimeType = input.mimeType?.trim() || 'application/octet-stream';

    if (input.mode === 'multipart') {
      if (!input.sessionId || !input.parts || input.parts.length === 0) {
        throw new BadRequestException(
          'Multipart completion requires sessionId and uploaded parts',
        );
      }
      const completed = await filesPort.completeMultipart({
        sessionId: input.sessionId,
        parts: input.parts.map((p) => ({
          partNumber: p.partNumber,
          eTag: p.etag,
        })),
        actor: { userId: input.userId, spaceId: input.spaceId },
      });
      const artifact = await this.finalizeInputBlob(input, {
        blobId: completed.blobId,
        filename: completed.filename,
        mimeType: completed.mimeType || mimeType,
        sizeBytes: completed.blob.sizeBytes,
        sha256:
          (completed.blob.checksumVerified
            ? completed.blob.contentHashHex
            : undefined) ||
          sha256 ||
          completed.blob.contentHashHex ||
          null,
      });
      return { artifact, isDeduplicated: completed.isDeduplicated };
    }

    if (!input.storageKey) {
      throw new BadRequestException(
        'Single presigned completion requires storageKey',
      );
    }
    const completed = await filesPort.completePresignedUpload({
      userId: input.userId,
      spaceId: input.spaceId,
      storageKey: input.storageKey,
      filename: cleanFilename,
      sizeBytes: input.sizeBytes,
      mimeType,
      contentHash: sha256,
    });
    const artifact = await this.finalizeInputBlob(input, {
      blobId: completed.blobId,
      filename: completed.cleanFilename,
      mimeType: completed.mimeType || mimeType,
      sizeBytes: completed.sizeBytes,
      sha256:
        (completed.blob.checksumVerified
          ? completed.blob.contentHashHex
          : undefined) ||
        sha256 ||
        completed.blob.contentHashHex ||
        null,
    });
    return { artifact, isDeduplicated: completed.isDeduplicated };
  }

  async getDownloadInfo(spaceId: string, id: string) {
    const artifact = await this.repo.findById(spaceId, id);
    if (!artifact) throw new NotFoundException(`Artifact ${id} not found`);
    if (!artifact.fileNodeId) {
      throw new BadRequestException(
        'Artifact does not have an uploaded binary file',
      );
    }

    const fileNode = await this.repo.findFileNodeWithBlob(
      spaceId,
      artifact.fileNodeId,
    );
    if (!fileNode) {
      throw new NotFoundException('Backing file node is missing or deleted');
    }

    const url =
      fileNode.blobId && this.filesPort
        ? this.filesPort.createSignedContentUrl(fileNode.blobId, {
            filename: fileNode.filename,
            download: true,
          })
        : fileNode.blobId
          ? `/api/v1/files/${encodeURIComponent(fileNode.blobId)}/content`
          : `/api/v1/files/${encodeURIComponent(fileNode.id)}/download`;

    return {
      url,
      filename: fileNode.filename,
      sizeBytes: Number(fileNode.size),
      sha256: artifact.sha256 ?? blobHashToHex(fileNode.blob?.contentHash),
    };
  }

  async updateStage(spaceId: string, id: string, stage: ArtifactStage) {
    const res = await this.repo.update(spaceId, id, { stage });
    if (res.count === 0)
      throw new NotFoundException(`Artifact ${id} not found`);
    const updated = await this.getById(spaceId, id);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId,
      artifactId: id,
      action: 'updated',
      stage,
    });
    return updated;
  }

  async softDelete(spaceId: string, id: string) {
    const res = await this.repo.softDelete(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Artifact ${id} not found`);
    if (this.filesPort && typeof this.filesPort.detachBlobRef === 'function') {
      await this.filesPort.detachBlobRef(ARTIFACT_BLOB_OWNER_TYPE, id);
    }
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId,
      artifactId: id,
      action: 'deleted',
    });
    return { deleted: true };
  }

  async linkToRun(
    spaceId: string,
    artifactId: string,
    runId: string,
    role: ArtifactRole,
  ) {
    await this.getById(spaceId, artifactId);
    await this.assertWritableRunInSpace(spaceId, runId);
    const linked = await this.repo.linkToRun(runId, artifactId, role);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId,
      artifactId,
      runId,
      role,
      action: 'linked',
    });
    return linked;
  }

  async unlinkFromRun(
    spaceId: string,
    artifactId: string,
    runId: string,
    role: ArtifactRole,
  ) {
    await this.getById(spaceId, artifactId);
    await this.assertWritableRunInSpace(spaceId, runId);
    await this.repo.unlinkFromRun(runId, artifactId, role);
    this.events?.emit(EXPERIMENTS_DOMAIN_EVENTS.ARTIFACT_CHANGED, {
      spaceId,
      artifactId,
      runId,
      role,
      action: 'unlinked',
    });
    return { unlinked: true };
  }
}
