import { Injectable } from '@nestjs/common';
import type {
  ArtifactKind,
  ArtifactRole,
  ArtifactStage,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '@/core';

export interface PersistCasArtifactInput {
  spaceId: string;
  userId: string;
  fileNodeId: string;
  blobId: string;
  filename: string;
  mimeType: string;
  sizeBytes: bigint;
  sha256: string | null;
  kind: ArtifactKind;
  name: string;
  version: string;
  format: string | null;
  stage: ArtifactStage;
  description: string | null;
  runId: string | null;
  role: ArtifactRole;
}

@Injectable()
export class ArtifactRepository {
  constructor(private readonly prisma: PrismaService) {}

  listBySpace(spaceId: string, kind?: ArtifactKind, stage?: ArtifactStage) {
    return this.prisma.experimentArtifact.findMany({
      where: {
        spaceId,
        deletedAt: null,
        ...(kind ? { kind } : {}),
        ...(stage ? { stage } : {}),
      },
      include: {
        _count: { select: { runLinks: true } },
        runLinks: {
          where: { run: { spaceId, deletedAt: null } },
          select: {
            id: true,
            runId: true,
            role: true,
            run: { select: { id: true, name: true, status: true } },
          },
        },
      },
      orderBy: { updatedAt: 'desc' },
    });
  }

  findById(spaceId: string, id: string) {
    return this.prisma.experimentArtifact.findFirst({
      where: { id, spaceId, deletedAt: null },
      include: {
        _count: { select: { runLinks: true } },
        runLinks: {
          where: { run: { spaceId, deletedAt: null } },
          include: { run: { select: { id: true, name: true, status: true } } },
        },
      },
    });
  }

  findRunInSpace(spaceId: string, runId: string) {
    return this.prisma.experimentRun.findFirst({
      where: { id: runId, spaceId, deletedAt: null },
      select: { id: true, name: true, isFrozen: true },
    });
  }

  findFileNodeWithBlob(spaceId: string, fileNodeId: string) {
    return this.prisma.fileNode.findFirst({
      where: { id: fileNodeId, spaceId, deletedAt: null, isFolder: false },
      include: { blob: true },
    });
  }

  async findExistingCasBlobInSpace(spaceId: string, sha256: string) {
    const rec = await this.prisma.experimentArtifact.findFirst({
      where: { spaceId, sha256, deletedAt: null, fileNodeId: { not: null } },
      select: { fileNodeId: true },
    });
    if (!rec?.fileNodeId) return null;
    const node = await this.findFileNodeWithBlob(spaceId, rec.fileNodeId);
    return node?.blob?.status === 'READY' ? node.blob : null;
  }

  create(data: Prisma.ExperimentArtifactUncheckedCreateInput) {
    return this.prisma.experimentArtifact.create({ data });
  }

  persistCasArtifact(input: PersistCasArtifactInput) {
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
          stage: input.stage,
          description: input.description,
        },
        update: {
          fileNodeId: input.fileNodeId,
          format: input.format,
          sizeBytes: input.sizeBytes,
          sha256: input.sha256,
          stage: input.stage,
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

  update(
    spaceId: string,
    id: string,
    data: Prisma.ExperimentArtifactUncheckedUpdateInput,
  ) {
    return this.prisma.experimentArtifact.updateMany({
      where: { id, spaceId, deletedAt: null },
      data,
    });
  }

  async softDelete(spaceId: string, id: string) {
    return this.prisma.$transaction(async (tx) => {
      const target = await tx.experimentArtifact.findFirst({
        where: { id, spaceId, deletedAt: null },
        select: { fileNodeId: true },
      });
      const res = await tx.experimentArtifact.updateMany({
        where: { id, spaceId, deletedAt: null },
        data: { deletedAt: new Date() },
      });
      if (res.count > 0 && target?.fileNodeId) {
        await tx.fileNode.updateMany({
          where: {
            id: target.fileNodeId,
            spaceId,
            linkedToType: 'experiment',
            deletedAt: null,
          },
          data: { deletedAt: new Date() },
        });
      }
      return res;
    });
  }

  linkToRun(runId: string, artifactId: string, role: ArtifactRole) {
    return this.prisma.experimentRunArtifact.upsert({
      where: { runId_artifactId_role: { runId, artifactId, role } },
      create: { runId, artifactId, role },
      update: {},
    });
  }

  unlinkFromRun(runId: string, artifactId: string, role: ArtifactRole) {
    return this.prisma.experimentRunArtifact.deleteMany({
      where: { runId, artifactId, role },
    });
  }
}
