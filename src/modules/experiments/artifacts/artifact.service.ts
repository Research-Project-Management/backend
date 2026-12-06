import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import type {
  ArtifactKind,
  ArtifactRole,
  ArtifactStage,
  Prisma,
} from '@prisma/client';
import { FILES_PORT } from '@/modules/files/files.constant';
import type { IFilesPort } from '@/modules/files/types/files.type';
import { ArtifactRepository } from './artifact.repository';

const ARTIFACT_BLOB_OWNER_TYPE = 'experiment_artifact';

function inferExtension(filename: string): string | null {
  const idx = filename.lastIndexOf('.');
  if (idx <= 0 || idx === filename.length - 1) return null;
  return filename
    .slice(idx + 1)
    .toLowerCase()
    .slice(0, 32);
}

function blobHashToHex(
  contentHash: Uint8Array | null | undefined,
): string | null {
  if (!contentHash || contentHash.byteLength === 0) return null;
  return Buffer.from(contentHash).toString('hex');
}

function serializeArtifact<T extends { sizeBytes: bigint }>(
  row: T,
): Omit<T, 'sizeBytes'> & { sizeBytes: number } {
  return {
    ...row,
    sizeBytes: Number(row.sizeBytes),
  };
}

@Injectable()
export class ArtifactService {
  constructor(
    private readonly repo: ArtifactRepository,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  async list(spaceId: string, kind?: ArtifactKind) {
    const rows = await this.repo.listBySpace(spaceId, kind);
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

    return serializeArtifact(created);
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
    return this.getById(spaceId, id);
  }

  async softDelete(spaceId: string, id: string) {
    const res = await this.repo.softDelete(spaceId, id);
    if (res.count === 0)
      throw new NotFoundException(`Artifact ${id} not found`);
    if (this.filesPort) {
      await this.filesPort.detachBlobRef(ARTIFACT_BLOB_OWNER_TYPE, id);
    }
    return { deleted: true };
  }

  async linkToRun(
    spaceId: string,
    artifactId: string,
    runId: string,
    role: ArtifactRole,
  ) {
    await this.getById(spaceId, artifactId);
    return this.repo.linkToRun(runId, artifactId, role);
  }

  async unlinkFromRun(
    spaceId: string,
    artifactId: string,
    runId: string,
    role: ArtifactRole,
  ) {
    await this.getById(spaceId, artifactId);
    await this.repo.unlinkFromRun(runId, artifactId, role);
    return { unlinked: true };
  }
}
