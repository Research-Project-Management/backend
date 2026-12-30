import { Injectable } from '@nestjs/common';
import type { ArtifactKind, ArtifactRole, ArtifactStage } from '@prisma/client';
import { PrismaService } from '@/core';

export interface PersistIngestedArtifactInput {
  spaceId: string;
  userId: string;
  fileNodeId: string;
  blobId: string;
  filename: string;
  mimeType: string;
  sizeBytes: bigint;
  sha256: string;
  kind: ArtifactKind;
  name: string;
  version: string;
  format: string | null;
  stage?: ArtifactStage;
  description: string | null;
  runId: string | null;
  role: ArtifactRole;
}

@Injectable()
export class IngestionRepository {
  constructor(private readonly prisma: PrismaService) {}

  async beginExperimentBatchIdempotency(input: {
    spaceId: string;
    actorId: string;
    key: string;
    requestHash: string;
    expiresAt: Date;
  }): Promise<
    | { kind: 'claimed' }
    | { kind: 'replay'; responseBody: unknown }
    | { kind: 'in_progress' }
    | { kind: 'conflict' }
  > {
    const existing = await this.prisma.idempotencyRecord.findUnique({
      where: {
        spaceId_idempotencyKey: {
          spaceId: input.spaceId,
          idempotencyKey: input.key,
        },
      },
    });

    if (existing && existing.expiresAt > new Date()) {
      if (existing.requestHash && existing.requestHash !== input.requestHash) {
        return { kind: 'conflict' };
      }
      if (existing.status === 'completed') {
        return { kind: 'replay', responseBody: existing.responseBody };
      }
      return { kind: 'in_progress' };
    }

    if (existing) {
      await this.prisma.idempotencyRecord.delete({
        where: { id: existing.id },
      });
    }

    try {
      await this.prisma.idempotencyRecord.create({
        data: {
          spaceId: input.spaceId,
          actorId: input.actorId,
          idempotencyKey: input.key,
          requestHash: input.requestHash,
          expiresAt: input.expiresAt,
        },
      });
      return { kind: 'claimed' };
    } catch (error) {
      // A concurrent request may have won the unique insert. Re-read and let
      // the caller return a safe replay/conflict instead of executing twice.
      if ((error as { code?: string }).code !== 'P2002') throw error;
      const concurrent = await this.prisma.idempotencyRecord.findUnique({
        where: {
          spaceId_idempotencyKey: {
            spaceId: input.spaceId,
            idempotencyKey: input.key,
          },
        },
      });
      if (!concurrent) return { kind: 'in_progress' };
      if (
        concurrent.requestHash &&
        concurrent.requestHash !== input.requestHash
      ) {
        return { kind: 'conflict' };
      }
      return concurrent.status === 'completed'
        ? { kind: 'replay', responseBody: concurrent.responseBody }
        : { kind: 'in_progress' };
    }
  }

  completeExperimentBatchIdempotency(
    spaceId: string,
    key: string,
    responseBody: unknown,
  ) {
    return this.prisma.idempotencyRecord.updateMany({
      where: { spaceId, idempotencyKey: key, status: 'in_progress' },
      data: {
        status: 'completed',
        statusCode: 201,
        responseBody: responseBody as object,
      },
    });
  }

  releaseExperimentBatchIdempotency(spaceId: string, key: string) {
    return this.prisma.idempotencyRecord.deleteMany({
      where: { spaceId, idempotencyKey: key, status: 'in_progress' },
    });
  }

  async findExistingCasBlobInSpace(spaceId: string, sha256: string) {
    const art = await this.prisma.experimentArtifact.findFirst({
      where: { spaceId, sha256, deletedAt: null, fileNodeId: { not: null } },
      select: { fileNodeId: true },
    });
    if (!art?.fileNodeId) return null;
    const fn = await this.prisma.fileNode.findFirst({
      where: {
        id: art.fileNodeId,
        spaceId,
        deletedAt: null,
        isFolder: false,
        blobId: { not: null },
      },
      include: { blob: true },
    });
    return fn?.blob?.status === 'READY' ? fn.blob : null;
  }

  async persistUploadedArtifact(input: PersistIngestedArtifactInput) {
    return this.prisma.$transaction(async (tx) => {
      const prevArtifact = await tx.experimentArtifact.findUnique({
        where: {
          spaceId_kind_name_version: {
            spaceId: input.spaceId,
            kind: input.kind,
            name: input.name,
            version: input.version,
          },
        },
        select: { id: true, fileNodeId: true },
      });

      if (prevArtifact?.fileNodeId) {
        await tx.fileNode.updateMany({
          where: {
            id: prevArtifact.fileNodeId,
            spaceId: input.spaceId,
            linkedToType: 'experiment',
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
      }

      await tx.fileNode.create({
        data: {
          id: input.fileNodeId,
          spaceId: input.spaceId,
          createdById: input.userId,
          filename: input.filename,
          size: input.sizeBytes,
          mimeType: input.mimeType,
          isFolder: false,
          blobId: input.blobId,
          linkedToType: 'experiment',
          linkedToId: input.runId,
        },
      });

      const artifact = await tx.experimentArtifact.upsert({
        where: {
          spaceId_kind_name_version: {
            spaceId: input.spaceId,
            kind: input.kind,
            name: input.name,
            version: input.version,
          },
        },
        create: {
          spaceId: input.spaceId,
          createdById: input.userId,
          fileNodeId: input.fileNodeId,
          kind: input.kind,
          name: input.name,
          version: input.version,
          format: input.format,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          stage: input.stage ?? 'staging',
          description: input.description,
        },
        update: {
          fileNodeId: input.fileNodeId,
          format: input.format,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          ...(input.stage ? { stage: input.stage } : {}),
          description: input.description ?? undefined,
          deletedAt: null,
        },
      });

      if (input.runId) {
        await tx.experimentRunArtifact.upsert({
          where: {
            runId_artifactId_role: {
              runId: input.runId,
              artifactId: artifact.id,
              role: input.role,
            },
          },
          create: {
            runId: input.runId,
            artifactId: artifact.id,
            role: input.role,
          },
          update: {},
        });
      }

      return artifact;
    });
  }
}
