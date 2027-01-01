import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type { Prisma } from '@prisma/client';
import type { StorageFileKnowledgeRow } from './domain/knowledge.mapper';

@Injectable()
export class KnowledgeRepository {
  constructor(private readonly prisma: PrismaService) {}

  async findFileById(fileId: string) {
    if (!this.prisma.fileNode?.findUnique) return null;
    return this.prisma.fileNode
      .findUnique({
        where: { id: fileId },
      })
      .catch(() => null);
  }

  async updateFileMetadata(
    fileId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    if (!this.prisma.fileNode?.update) return;
    await this.prisma.fileNode.update({
      where: { id: fileId },
      data: {
        metadata: metadata as Prisma.InputJsonValue,
      },
    });
  }

  async createAiFileNode(input: {
    id: string;
    spaceId: string;
    createdById: string;
    filename: string;
    mimeType: string;
    size: bigint;
    blobId: string | null;
    linkedToType?: string | null;
    linkedToId?: string | null;
    metadata: Record<string, unknown>;
  }): Promise<StorageFileKnowledgeRow | null> {
    if (!this.prisma.fileNode?.create) return null;
    return this.prisma.fileNode
      .create({
        data: {
          id: input.id,
          spaceId: input.spaceId,
          createdById: input.createdById,
          filename: input.filename,
          mimeType: input.mimeType,
          size: input.size,
          isFolder: false,
          blobId: input.blobId,
          linkedToType: input.linkedToType ?? null,
          linkedToId: input.linkedToId ?? null,
          metadata: input.metadata as Prisma.InputJsonValue,
        },
        select: {
          id: true,
          spaceId: true,
          createdById: true,
          filename: true,
          mimeType: true,
          size: true,
          blobId: true,
          metadata: true,
          createdAt: true,
        },
      })
      .catch(() => null);
  }

  async softDeleteFileNode(fileId: string): Promise<void> {
    if (!this.prisma.fileNode?.update) return;
    await this.prisma.fileNode
      .update({
        where: { id: fileId },
        data: { deletedAt: new Date(), blobId: null },
      })
      .catch(() => undefined);
  }

  async findExpiredEphemeralUploads(
    cutoff: Date,
    limit: number,
  ): Promise<
    Array<{
      id: string;
      spaceId: string;
      blobId: string | null;
      metadata: unknown;
    }>
  > {
    if (!this.prisma.fileNode?.findMany) return [];
    return this.prisma.fileNode
      .findMany({
        where: {
          linkedToType: 'ai_upload',
          deletedAt: null,
          createdAt: { lt: cutoff },
          metadata: { path: ['aiUploaded'], equals: true },
          AND: [{ metadata: { path: ['ragStatus'], equals: 'ephemeral' } }],
        },
        select: {
          id: true,
          spaceId: true,
          blobId: true,
          metadata: true,
        },
        orderBy: { createdAt: 'asc' },
        take: Math.max(1, limit),
      })
      .catch(() => []);
  }

  async countChatFiles(chatId: string, spaceId: string): Promise<number> {
    if (!this.prisma.fileNode?.count) return 0;
    return this.prisma.fileNode
      .count({
        where: {
          spaceId,
          linkedToType: 'ai_chat',
          linkedToId: chatId,
          deletedAt: null,
        },
      })
      .catch(() => 0);
  }

  async listSpaceFiles(spaceId: string): Promise<StorageFileKnowledgeRow[]> {
    if (!this.prisma.fileNode?.findMany) return [];
    const rows = await this.prisma.fileNode
      .findMany({
        where: {
          spaceId,
          deletedAt: null,
          isFolder: false,
        },
        select: {
          id: true,
          spaceId: true,
          createdById: true,
          filename: true,
          mimeType: true,
          size: true,
          blobId: true,
          metadata: true,
          createdAt: true,
        },
        orderBy: { updatedAt: 'desc' },
      })
      .catch(() => []);
    return Array.isArray(rows) ? rows : [];
  }

  async findFilesBulk(
    ids: string[],
    spaceId: string,
  ): Promise<StorageFileKnowledgeRow[]> {
    if (!ids.length || !this.prisma.fileNode?.findMany) return [];
    const rows = await this.prisma.fileNode
      .findMany({
        where: {
          id: { in: ids },
          spaceId,
          deletedAt: null,
        },
        select: {
          id: true,
          spaceId: true,
          createdById: true,
          filename: true,
          mimeType: true,
          size: true,
          blobId: true,
          metadata: true,
          createdAt: true,
        },
      })
      .catch(() => []);
    return Array.isArray(rows) ? rows : [];
  }

  async findOwnedFileByDocId(
    docId: string,
    spaceId: string,
  ): Promise<StorageFileKnowledgeRow | null> {
    if (!this.prisma.fileNode?.findFirst) return null;
    return this.prisma.fileNode
      .findFirst({
        where: {
          spaceId,
          deletedAt: null,
          OR: [
            { id: docId },
            { blobId: docId },
            { metadata: { path: ['ragDocId'], equals: docId } },
          ],
        },
        select: {
          id: true,
          spaceId: true,
          createdById: true,
          filename: true,
          mimeType: true,
          size: true,
          blobId: true,
          metadata: true,
          createdAt: true,
        },
      })
      .catch(() => null);
  }
}
