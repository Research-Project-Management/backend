import { Injectable } from '@nestjs/common';
import type { ArtifactKind, ArtifactRole, Prisma } from '@prisma/client';
import { PrismaService } from '@/core';

@Injectable()
export class ArtifactRepository {
  constructor(private readonly prisma: PrismaService) {}

  listBySpace(spaceId: string, kind?: ArtifactKind) {
    return this.prisma.experimentArtifact.findMany({
      where: { spaceId, deletedAt: null, ...(kind ? { kind } : {}) },
      include: {
        _count: { select: { runLinks: true } },
        runLinks: {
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
          include: { run: { select: { id: true, name: true, status: true } } },
        },
      },
    });
  }

  findFileNodeWithBlob(spaceId: string, fileNodeId: string) {
    return this.prisma.fileNode.findFirst({
      where: { id: fileNodeId, spaceId, deletedAt: null, isFolder: false },
      include: { blob: true },
    });
  }

  create(data: Prisma.ExperimentArtifactUncheckedCreateInput) {
    return this.prisma.experimentArtifact.create({ data });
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

  softDelete(spaceId: string, id: string) {
    return this.prisma.experimentArtifact.updateMany({
      where: { id, spaceId, deletedAt: null },
      data: { deletedAt: new Date() },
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
