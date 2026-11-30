/**
 * history/history.mapper.ts
 * Domain Mapper & CAS FileBlob lookup helper for 3NF History Schema.
 */

import { createHash } from 'node:crypto';
import { isUUID } from 'class-validator';
import { PrismaService } from '@/core';
import { type IFilesPort } from '@/modules/files/types/files.type';
import {
  HistoryBlob as PrismaBlob,
  PageSnapshot as PrismaSnapshot,
  PageSnapshotFile as PrismaSnapshotFile,
  PageSnapshotLabel as PrismaLabel,
} from '@prisma/client';
import {
  FileSnapshotVo,
  Snapshot,
  SnapshotNormalizer,
} from './domain/snapshot';
import { VersionLabel } from './domain/label';

export type PrismaSnapshotFileWithBlob = PrismaSnapshotFile & {
  blob?: PrismaBlob | null;
};

export type PrismaLabelWithSnapshot = PrismaLabel & {
  snapshot?: { spaceId: string; version: number } | null;
  spaceId?: string;
  projectId?: string;
  version?: number;
};

export type PrismaSnapshotWithRelations = PrismaSnapshot & {
  files?: PrismaSnapshotFileWithBlob[] | unknown;
  labels?: PrismaLabelWithSnapshot[];
  _count?: { files?: number };
};

export function computeHistoryContentHash(raw: string): string {
  return createHash('sha256').update(raw, 'utf8').digest('hex');
}

export class HistoryMapper {
  public static toDomainLabel(
    prisma: PrismaLabelWithSnapshot,
    fallbackContext?: { spaceId?: string; version?: number },
  ): VersionLabel {
    const spaceId =
      prisma.snapshot?.spaceId ??
      prisma.spaceId ??
      prisma.projectId ??
      fallbackContext?.spaceId ??
      '';
    const version =
      prisma.snapshot?.version ??
      prisma.version ??
      fallbackContext?.version ??
      1;
    return VersionLabel.create({
      id: prisma.id,
      projectId: spaceId,
      spaceId,
      pageId: prisma.pageId,
      snapshotId: prisma.snapshotId,
      version,
      label: prisma.label,
      createdById: prisma.createdById,
      createdAt: prisma.createdAt,
      updatedAt: prisma.updatedAt,
    });
  }

  public static parseSnapshotFiles(
    rawFiles: unknown,
  ): Map<string, FileSnapshotVo> {
    if (Array.isArray(rawFiles)) {
      const map = new Map<string, FileSnapshotVo>();
      for (const row of rawFiles as PrismaSnapshotFileWithBlob[]) {
        const pathname = row.pathname.startsWith('/')
          ? row.pathname
          : `/${row.pathname}`;
        const trimmedHash = (row.contentHash || '').trim();
        if (row.kind === 'file') {
          map.set(
            pathname,
            FileSnapshotVo.createFile(
              pathname,
              row.entityId ?? '',
              trimmedHash,
              row.blob?.sizeBytes ?? 0,
              row.blob?.storageKey ?? null,
            ),
          );
        } else {
          const text = row.blob?.content ?? '';
          map.set(
            pathname,
            FileSnapshotVo.createDoc(
              pathname,
              row.entityId ?? '',
              text.split('\n'),
              trimmedHash,
              row.isRoot,
            ),
          );
        }
      }
      return map;
    }
    return SnapshotNormalizer.parseSnapshotFiles(rawFiles);
  }

  public static toDomainHeader(record: {
    id: string;
    spaceId?: string;
    projectId?: string;
    pageId?: string;
    version: number;
    summary: string | null;
    createdById: string | null;
    isAutomatic: boolean;
    createdAt: Date;
    files?: unknown;
    fileCount?: number;
    changedFiles?: string[];
    totalBytes?: number;
    _count?: { files?: number };
    labels?: PrismaLabelWithSnapshot[];
  }): Snapshot {
    const spaceId = record.spaceId ?? record.projectId ?? '';
    const labels = record.labels
      ? record.labels.map((l) =>
          this.toDomainLabel(l, { spaceId, version: record.version }),
        )
      : [];
    const resolvedFileCount =
      record._count?.files ??
      record.fileCount ??
      (Array.isArray(record.files) ? record.files.length : 0);

    return Snapshot.create({
      id: record.id,
      projectId: spaceId,
      spaceId,
      pageId: record.pageId,
      version: record.version,
      summary: record.summary,
      createdById: record.createdById,
      isAutomatic: record.isAutomatic,
      files: new Map(),
      fileCount: resolvedFileCount,
      changedFiles: record.changedFiles ?? [],
      labels,
      createdAt: record.createdAt,
    });
  }

  public static toDomain(
    prisma: PrismaSnapshotWithRelations & { projectId?: string },
  ): Snapshot {
    const spaceId = prisma.spaceId ?? prisma.projectId ?? '';
    const filesMap = this.parseSnapshotFiles(prisma.files);
    const labels = prisma.labels
      ? prisma.labels.map((l) =>
          this.toDomainLabel(l, { spaceId, version: prisma.version }),
        )
      : [];

    return Snapshot.create({
      id: prisma.id,
      projectId: spaceId,
      spaceId,
      pageId: prisma.pageId,
      version: prisma.version,
      summary: prisma.summary,
      createdById: prisma.createdById,
      isAutomatic: prisma.isAutomatic,
      files: filesMap,
      labels,
      createdAt: prisma.createdAt,
    });
  }
}

export async function resolveCasFileBlobId(
  prisma: PrismaService | undefined,
  filesPort: IFilesPort | undefined,
  params: {
    blobId?: string | null;
    storageKey?: string | null;
    contentHash?: string | null;
  },
): Promise<string | null> {
  if (params.blobId && isUUID(params.blobId)) {
    return params.blobId;
  }

  const cleanKey = params.storageKey?.trim() || null;
  if (cleanKey && prisma?.fileBlob?.findFirst) {
    const byKey = await Promise.resolve(
      prisma.fileBlob.findFirst({
        where: { storageKey: cleanKey },
        select: { id: true },
      }),
    ).catch(() => null);
    if (byKey?.id) return byKey.id;
  }

  const cleanHash = params.contentHash?.trim().toLowerCase() || '';
  if (/^[0-9a-f]{64}$/.test(cleanHash)) {
    if (typeof filesPort?.findBlobByHash === 'function') {
      const byPort = await filesPort.findBlobByHash(cleanHash).catch(() => null);
      if (byPort?.id) return byPort.id;
    }
    if (prisma?.fileBlob?.findFirst) {
      const byHash = await Promise.resolve(
        prisma.fileBlob.findFirst({
          where: { contentHash: Buffer.from(cleanHash, 'hex') },
          select: { id: true },
        }),
      ).catch(() => null);
      if (byHash?.id) return byHash.id;
    }
  }

  return null;
}
