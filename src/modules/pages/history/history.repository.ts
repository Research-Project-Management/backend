/**
 * history/history.repository.ts
 * Prisma Persistence Repository for 3NF History Schema
 * (HistoryBlob, PageSnapshot, PageSnapshotFile, PageSnapshotLabel).
 */

import {
  ConflictException,
  Inject,
  Injectable,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '@/core';
import { FILES_PORT } from '@/modules/files/files.constant';
import { type IFilesPort } from '@/modules/files/types/files.type';
import { ensureCanonicalPageId } from '@/modules/pages/core';
import { Snapshot } from './domain/snapshot';
import { VersionLabel } from './domain/label';
import {
  type PrismaLabelWithSnapshot,
  type PrismaSnapshotFileWithBlob,
  type PrismaSnapshotWithRelations,
  HistoryMapper,
  resolveCasFileBlobId,
} from './history.mapper';
import { prepareAndPersistSnapshotBlobs } from './history-blob-writer.helper';
import {
  DEDUP_SPACE_BATCH_SIZE,
  compactAutoSnapshotsByDay,
  deduplicateIdenticalAutoSnapshotsPaginated,
  gcOrphanHistoryBlobs,
} from './history-maintenance.helper';

export {
  type PrismaLabelWithSnapshot,
  type PrismaSnapshotFileWithBlob,
  type PrismaSnapshotWithRelations,
  DEDUP_SPACE_BATCH_SIZE,
  HistoryMapper,
  resolveCasFileBlobId,
};

@Injectable()
export class HistoryRepository {
  constructor(
    private readonly prisma: PrismaService,
    @Optional()
    @Inject(FILES_PORT)
    private readonly filesPort?: IFilesPort,
  ) {}

  private async resolveTargetPageId(
    projectId: string,
    pageId?: string,
  ): Promise<string> {
    return ensureCanonicalPageId(this.prisma, projectId, pageId);
  }

  private async resolveNextVersion(
    projectId: string,
    fallbackVersion: number,
    pageId?: string,
  ): Promise<number> {
    const canonicalPageId = await this.resolveTargetPageId(projectId, pageId);
    const agg = await this.prisma.pageSnapshot.aggregate({
      where: { spaceId: projectId, pageId: canonicalPageId },
      _max: { version: true },
    });
    return Math.max(fallbackVersion, (agg?._max?.version ?? 0) + 1);
  }

  public async saveSnapshot(snapshot: Snapshot): Promise<Snapshot> {
    let candidateVersion = snapshot.version;
    const maxAttempts = 3;
    const canonicalPageId = await this.resolveTargetPageId(
      snapshot.projectId,
      snapshot.pageId,
    );

    const { totalBytes, fileRows } = await prepareAndPersistSnapshotBlobs(
      this.prisma,
      this.filesPort,
      snapshot,
    );

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      try {
        const created = await this.prisma.pageSnapshot.create({
          data: {
            id: snapshot.id,
            spaceId: snapshot.projectId,
            pageId: canonicalPageId,
            version: candidateVersion,
            summary: snapshot.summary,
            createdById: snapshot.createdById,
            isAutomatic: snapshot.isAutomatic,
            totalBytes,
            createdAt: snapshot.createdAt,
            ...(fileRows.length > 0 ? { files: { create: fileRows } } : {}),
          },
          include: {
            files: { include: { blob: true } },
            labels: true,
          },
        });
        return HistoryMapper.toDomain(created);
      } catch (err: unknown) {
        const code = (err as { code?: string })?.code;
        if (code === 'P2002' && attempt < maxAttempts - 1) {
          candidateVersion = await this.resolveNextVersion(
            snapshot.projectId,
            candidateVersion + 1,
            canonicalPageId,
          );
          continue;
        }
        throw err;
      }
    }

    throw new ConflictException(
      `Failed to save immutable snapshot for project ${snapshot.projectId} after ${maxAttempts} attempts`,
    );
  }

  public async findByVersion(
    projectId: string,
    version: number,
    pageId?: string,
  ): Promise<Snapshot | null> {
    const canonicalPageId = await this.resolveTargetPageId(projectId, pageId);
    const found = await this.prisma.pageSnapshot.findFirst({
      where: { spaceId: projectId, pageId: canonicalPageId, version },
      include: { files: { include: { blob: true } }, labels: true },
    });
    return found ? HistoryMapper.toDomain(found) : null;
  }

  public async getLatestVersion(
    projectId: string,
    pageId?: string,
  ): Promise<number> {
    const canonicalPageId = await this.resolveTargetPageId(projectId, pageId);
    const agg = await this.prisma.pageSnapshot.aggregate({
      where: { spaceId: projectId, pageId: canonicalPageId },
      _max: { version: true },
    });
    if (agg?._max?.version !== undefined) {
      return agg._max.version ?? 0;
    }
    const latest = await this.prisma.pageSnapshot.findFirst({
      where: { spaceId: projectId, pageId: canonicalPageId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    return latest ? latest.version : 0;
  }

  public async listVersions(
    projectId: string,
    pageId?: string,
  ): Promise<Snapshot[]> {
    const canonicalPageId = await this.resolveTargetPageId(projectId, pageId);
    const records = await this.prisma.pageSnapshot.findMany({
      where: { spaceId: projectId, pageId: canonicalPageId },
      orderBy: { version: 'desc' },
      take: 500,
      select: {
        id: true,
        spaceId: true,
        pageId: true,
        version: true,
        summary: true,
        createdById: true,
        isAutomatic: true,
        totalBytes: true,
        createdAt: true,
        labels: true,
        files: { select: { pathname: true, contentHash: true } },
        _count: { select: { files: true } },
      },
    });

    const fileMaps = records.map((r) => {
      const m = new Map<string, string>();
      for (const f of r.files ?? []) {
        m.set(f.pathname, (f.contentHash || '').trim().toLowerCase());
      }
      return m;
    });

    return records.map((r, idx) => {
      const currMap = fileMaps[idx];
      const prevMap = idx < records.length - 1 ? fileMaps[idx + 1] : null;
      const changedFiles: string[] = [];

      if (!prevMap) {
        for (const p of currMap.keys()) changedFiles.push(p);
      } else {
        for (const [p, hash] of currMap.entries()) {
          if (prevMap.get(p) !== hash) changedFiles.push(p);
        }
        for (const p of prevMap.keys()) {
          if (!currMap.has(p)) changedFiles.push(p);
        }
      }
      changedFiles.sort();

      return HistoryMapper.toDomainHeader({ ...r, changedFiles });
    });
  }

  public async saveLabel(label: VersionLabel): Promise<VersionLabel> {
    const snapRow = this.prisma.pageSnapshot?.findUnique
      ? await Promise.resolve(
          this.prisma.pageSnapshot.findUnique({
            where: { id: label.snapshotId },
            select: { pageId: true, spaceId: true, version: true },
          }),
        ).catch(() => null)
      : null;
    const targetPageId =
      snapRow?.pageId ||
      (await this.resolveTargetPageId(label.projectId, label.pageId));

    const existing = await this.prisma.pageSnapshotLabel.findFirst?.({
      where: { pageId: targetPageId, label: label.label },
    });

    const saved = existing
      ? await this.prisma.pageSnapshotLabel.update({
          where: { id: existing.id },
          data: {
            snapshotId: label.snapshotId,
            label: label.label,
            updatedAt: label.updatedAt,
          },
          include: { snapshot: { select: { spaceId: true, version: true } } },
        })
      : await this.prisma.pageSnapshotLabel.create({
          data: {
            id: label.id,
            pageId: targetPageId,
            snapshotId: label.snapshotId,
            label: label.label,
            createdById: label.createdById,
            createdAt: label.createdAt,
            updatedAt: label.updatedAt,
          },
          include: { snapshot: { select: { spaceId: true, version: true } } },
        });

    return HistoryMapper.toDomainLabel(saved, {
      spaceId: snapRow?.spaceId ?? label.projectId,
      version: snapRow?.version ?? label.version,
    });
  }

  public async deleteLabel(
    projectId: string,
    labelId: string,
    pageId?: string,
  ): Promise<void> {
    const canonicalPageId = pageId
      ? await this.resolveTargetPageId(projectId, pageId)
      : undefined;
    await this.prisma.pageSnapshotLabel.deleteMany({
      where: {
        id: labelId,
        snapshot: { spaceId: projectId },
        ...(canonicalPageId ? { pageId: canonicalPageId } : {}),
      },
    });
  }

  public async findLabelByName(
    projectId: string,
    label: string,
    pageId?: string,
  ): Promise<VersionLabel | null> {
    const canonicalPageId = await this.resolveTargetPageId(projectId, pageId);
    const found = await this.prisma.pageSnapshotLabel.findFirst({
      where: {
        pageId: canonicalPageId,
        label,
        snapshot: { spaceId: projectId },
      },
      include: { snapshot: { select: { spaceId: true, version: true } } },
    });
    return found
      ? HistoryMapper.toDomainLabel(found, { spaceId: projectId })
      : null;
  }

  public async listLabels(
    spaceId: string,
    pageId?: string,
  ): Promise<VersionLabel[]> {
    const canonicalPageId = pageId
      ? await this.resolveTargetPageId(spaceId, pageId)
      : undefined;
    const rows = await this.prisma.pageSnapshotLabel.findMany({
      where: {
        snapshot: { spaceId },
        ...(canonicalPageId ? { pageId: canonicalPageId } : {}),
      },
      include: { snapshot: { select: { spaceId: true, version: true } } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row) => HistoryMapper.toDomainLabel(row, { spaceId }));
  }

  public async findBlobInSpace(
    spaceId: string,
    contentHash: string,
  ): Promise<{
    contentHash: string;
    content: string | null;
    sizeBytes: number;
    inStorage: boolean;
    storageKey: string | null;
  } | null> {
    const match = await this.prisma.pageSnapshotFile.findFirst({
      where: { contentHash, snapshot: { spaceId } },
      include: { blob: true },
    });
    if (!match?.blob) return null;
    return {
      contentHash: (match.blob.contentHash || '').trim(),
      content: match.blob.content,
      sizeBytes: match.blob.sizeBytes,
      inStorage: match.blob.inStorage,
      storageKey: match.blob.storageKey,
    };
  }

  public async gcOrphanBlobs(): Promise<number> {
    return gcOrphanHistoryBlobs(this.prisma, this.filesPort);
  }

  public async deduplicateIdenticalAutoSnapshots(
    spaceId?: string,
  ): Promise<number> {
    return deduplicateIdenticalAutoSnapshotsPaginated(this.prisma, spaceId);
  }

  public async compactAutoSnapshots(
    spaceId?: string,
    olderThanDays = 30,
  ): Promise<number> {
    return compactAutoSnapshotsByDay(this.prisma, spaceId, olderThanDays);
  }
}
