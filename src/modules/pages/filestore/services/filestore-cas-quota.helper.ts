/**
 * modules/pages/filestore/services/filestore-cas-quota.helper.ts
 * Content-Addressable Storage (CAS) blob reference-counting, SpaceQuota reservation/rollback,
 * permanent-purge GC, and bounded-concurrency (8) bulk quota & blob reclamation.
 */

import { Logger } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import type { Readable } from 'node:stream';
import { mapWithConcurrency } from '@/core';
import { BlobStatus, type IFilesPort } from '@/modules/files/types/files.type';
import {
  ContentHash,
  PageBinaryAsset,
  StorageKey,
} from '../domain/file.entity';
import { FilestoreRepository } from '../repositories/filestore.repository';

const CAS_RECLAIM_CONCURRENCY = 8;
const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;

export interface FilestoreCasContext {
  readonly logger: Logger;
  readonly repository: FilestoreRepository;
  readonly filesPort?: IFilesPort;
  readonly eventEmitter?: EventEmitter2;
}

export async function applyUploadQuotaDelta(
  filesPort: IFilesPort | undefined,
  spaceId: string,
  sizeBytes: number,
  existingSizeBytes: number,
): Promise<bigint> {
  const netBytesDelta = BigInt(sizeBytes) - BigInt(existingSizeBytes);
  if (netBytesDelta > 0n && typeof filesPort?.reserveQuota === 'function') {
    await filesPort.reserveQuota(spaceId, netBytesDelta);
    return netBytesDelta;
  }
  if (netBytesDelta < 0n && typeof filesPort?.releaseQuota === 'function') {
    await filesPort.releaseQuota(spaceId, -netBytesDelta);
    return netBytesDelta;
  }
  return 0n;
}

export async function rollbackUploadQuotaAndBlob(
  filesPort: IFilesPort | undefined,
  spaceId: string,
  quotaDeltaApplied: bigint,
  acquiredNewBlobId: string | null,
  existingBlobId?: string | null,
): Promise<void> {
  if (quotaDeltaApplied > 0n && typeof filesPort?.releaseQuota === 'function') {
    await Promise.resolve(
      filesPort.releaseQuota(spaceId, quotaDeltaApplied),
    ).catch(() => undefined);
  } else if (
    quotaDeltaApplied < 0n &&
    typeof filesPort?.reserveQuota === 'function'
  ) {
    await Promise.resolve(
      filesPort.reserveQuota(spaceId, -quotaDeltaApplied),
    ).catch(() => undefined);
  }
  if (
    acquiredNewBlobId &&
    acquiredNewBlobId !== existingBlobId &&
    typeof filesPort?.releaseBlob === 'function'
  ) {
    await Promise.resolve(filesPort.releaseBlob(acquiredNewBlobId)).catch(
      () => undefined,
    );
  }
}

export async function resolveOrRegisterCasBlob(
  ctx: FilestoreCasContext,
  params: {
    spaceId: string;
    sanitizedName: string;
    bucketName: string;
    mimeType?: string;
    sizeBytes: number;
    contentHash: ContentHash;
    sha256Hex: string;
    dataStream: Readable;
    existing: PageBinaryAsset | null;
  },
): Promise<{
  storageKey: StorageKey;
  resolvedBlobId: string | null;
  acquiredNewBlobId: string | null;
}> {
  let storageKey = ctx.repository.buildStorageKey(params.contentHash);
  let blobExists = await ctx.repository.checkObjectExists(
    params.bucketName,
    storageKey.getValue(),
  );

  if (
    !blobExists &&
    typeof ctx.filesPort?.findBlobByHash === 'function' &&
    params.sha256Hex &&
    SHA256_HEX_REGEX.test(params.sha256Hex)
  ) {
    const casHit = await ctx.filesPort
      .findBlobByHash(params.sha256Hex)
      .catch(() => null);
    if (casHit?.status === BlobStatus.READY) {
      storageKey = StorageKey.fromRawKey(casHit.s3Key);
      blobExists = true;
    }
  }

  if (blobExists) {
    params.dataStream.destroy();
    ctx.logger.log(
      `[CAS Deduplication] Reusing existing blob '${storageKey.getValue()}' for file '${params.sanitizedName}' in space '${params.spaceId}'. (0 bytes written to storage)`,
    );
  } else {
    await ctx.repository.sendStream(
      params.bucketName,
      storageKey.getValue(),
      params.dataStream,
      {
        contentType: params.mimeType || 'application/octet-stream',
      },
    );
    ctx.logger.log(
      `[CAS Write] Stored new blob '${storageKey.getValue()}' (${params.sizeBytes} bytes) for space '${params.spaceId}'.`,
    );
  }

  let resolvedBlobId: string | null = params.existing?.blobId ?? null;
  let acquiredNewBlobId: string | null = null;
  const isIdenticalOverwrite = Boolean(
    params.existing?.blobId &&
    params.existing.hash.getValue() === params.contentHash.getValue(),
  );

  if (
    !isIdenticalOverwrite &&
    typeof ctx.filesPort?.registerUploadedObject === 'function' &&
    params.sha256Hex &&
    SHA256_HEX_REGEX.test(params.sha256Hex)
  ) {
    try {
      const casResult = await ctx.filesPort.registerUploadedObject({
        storageKey: storageKey.getValue(),
        sizeBytes: BigInt(params.sizeBytes),
        contentHashHex: params.sha256Hex,
      });
      if (casResult?.blob?.id) {
        resolvedBlobId = casResult.blob.id;
        acquiredNewBlobId = casResult.blob.id;
      }
      if (casResult?.blob?.s3Key)
        storageKey = StorageKey.fromRawKey(casResult.blob.s3Key);
    } catch (err: unknown) {
      ctx.logger.warn(
        `[CAS Ledger] Failed to register StorageBlob for '${params.sanitizedName}': ${(err as Error).message}`,
      );
    }
  }

  return { storageKey, resolvedBlobId, acquiredNewBlobId };
}

export async function purgeFileAndReleaseCasHelper(
  ctx: FilestoreCasContext,
  spaceId: string,
  fileId: string,
  file: PageBinaryAsset,
  pageId?: string | null,
): Promise<void> {
  const purgedFromDb =
    typeof ctx.repository.purge === 'function'
      ? await ctx.repository.purge(spaceId, fileId, pageId)
      : false;
  if (!purgedFromDb && !file.deleted) {
    const atomicDelete =
      typeof ctx.repository.markDeletedIfActive === 'function'
        ? await ctx.repository.markDeletedIfActive(spaceId, fileId, pageId)
        : null;
    if (atomicDelete === true) file.markDeleted();
    else if (atomicDelete === null) {
      file.markDeleted();
      await ctx.repository.save(file);
    }
  }

  if (file.sizeBytes > 0 && typeof ctx.filesPort?.releaseQuota === 'function') {
    await Promise.resolve(
      ctx.filesPort.releaseQuota(spaceId, BigInt(file.sizeBytes)),
    ).catch((err: unknown) => {
      ctx.logger.warn(
        `[Quota] Failed to decrement Space quota for project '${spaceId}': ${(err as Error).message}`,
      );
    });
  }

  if (typeof ctx.filesPort?.releaseBlob === 'function') {
    if (file.blobId) {
      await Promise.resolve(ctx.filesPort.releaseBlob(file.blobId)).catch(
        (err: unknown) => {
          ctx.logger.warn(
            `[CAS Ledger] Failed to release StorageBlob '${file.blobId}' for '${file.id}': ${(err as Error).message}`,
          );
        },
      );
    } else if (typeof ctx.filesPort?.findBlobByHash === 'function') {
      const rawHash = file.hash.getValue();
      if (SHA256_HEX_REGEX.test(rawHash)) {
        const blob = await Promise.resolve(
          ctx.filesPort.findBlobByHash(rawHash),
        ).catch(() => null);
        if (blob) {
          await Promise.resolve(ctx.filesPort.releaseBlob(blob.id)).catch(
            (err: unknown) => {
              ctx.logger.warn(
                `[CAS Ledger] Failed to release StorageBlob for '${file.id}': ${(err as Error).message}`,
              );
            },
          );
        }
      }
    }
  }

  ctx.eventEmitter?.emit('pages.file-tree.change', {
    spaceId,
    change: { action: 'delete', node: { id: fileId, fileId } },
  });

  if (typeof ctx.repository.countReferencesByHash === 'function') {
    const remainingRefs = await ctx.repository.countReferencesByHash(
      file.hash.getValue(),
    );
    if (
      remainingRefs === 0 &&
      typeof ctx.repository.deleteObject === 'function'
    ) {
      await Promise.resolve(
        ctx.repository.deleteObject(
          file.bucketName,
          file.storageKey.getValue(),
        ),
      )
        .then(() =>
          ctx.logger.log(
            `[CAS GC] Purged unreferenced physical blob '${file.storageKey.getValue()}'.`,
          ),
        )
        .catch((err: unknown) =>
          ctx.logger.warn(
            `[CAS GC] Failed to purge blob '${file.storageKey.getValue()}': ${(err as Error).message}`,
          ),
        );
    }
  }
}

async function fetchAssetsByIdsMap(
  repository: FilestoreRepository,
  spaceId: string,
  ids: readonly string[],
): Promise<Map<string, PageBinaryAsset>> {
  const uniqueIds = Array.from(new Set(ids));
  const map = new Map<string, PageBinaryAsset>();
  if (uniqueIds.length === 0) return map;

  if (typeof repository.findManyByProjectAndIds === 'function') {
    for (const f of await repository
      .findManyByProjectAndIds(spaceId, uniqueIds)
      .catch(() => [])) {
      map.set(f.id, f);
    }
    return map;
  }

  if (typeof repository.findByProjectAndId === 'function') {
    const fetched = await mapWithConcurrency(
      uniqueIds,
      CAS_RECLAIM_CONCURRENCY,
      (id) => repository.findByProjectAndId(spaceId, id).catch(() => null),
    );
    for (const f of fetched) if (f) map.set(f.id, f);
  }
  return map;
}

export async function reclaimDeletedFilesQuotaAndBlobsHelper(
  ctx: FilestoreCasContext,
  spaceId: string,
  fileIds: string[],
  deletedNodes?: Array<{
    fileId?: string | null;
    blobId?: string | null;
    sizeBytes?: number;
    hash?: string | null;
  }>,
): Promise<void> {
  if (!fileIds || fileIds.length === 0) return;

  let totalReclaimedBytes = 0n;
  const blobIdsToRelease: string[] = [];
  const hashesToRelease: string[] = [];

  if (deletedNodes && deletedNodes.length > 0) {
    const seenFileIds = new Set<string>();
    const nodesMissingBlob: Array<{ fileId: string; hash?: string | null }> =
      [];
    for (const n of deletedNodes) {
      if (!n.fileId || seenFileIds.has(n.fileId)) continue;
      seenFileIds.add(n.fileId);
      if (typeof n.sizeBytes === 'number' && n.sizeBytes > 0)
        totalReclaimedBytes += BigInt(n.sizeBytes);
      if (n.blobId) blobIdsToRelease.push(n.blobId);
      else nodesMissingBlob.push({ fileId: n.fileId, hash: n.hash });
    }
    if (nodesMissingBlob.length > 0) {
      const fetchedById = await fetchAssetsByIdsMap(
        ctx.repository,
        spaceId,
        nodesMissingBlob.map((n) => n.fileId),
      );
      for (const n of nodesMissingBlob) {
        const f = fetchedById.get(n.fileId);
        if (f?.blobId) blobIdsToRelease.push(f.blobId);
        else if (typeof n.hash === 'string' && SHA256_HEX_REGEX.test(n.hash))
          hashesToRelease.push(n.hash);
      }
    }
  } else {
    const fetchedById = await fetchAssetsByIdsMap(
      ctx.repository,
      spaceId,
      fileIds,
    );
    for (const f of fetchedById.values()) {
      if (f.sizeBytes > 0) totalReclaimedBytes += BigInt(f.sizeBytes);
      if (f.blobId) blobIdsToRelease.push(f.blobId);
      else {
        const rawHash = f.hash?.getValue?.();
        if (rawHash && SHA256_HEX_REGEX.test(rawHash))
          hashesToRelease.push(rawHash);
      }
    }
  }

  if (
    totalReclaimedBytes > 0n &&
    typeof ctx.filesPort?.releaseQuota === 'function'
  ) {
    await Promise.resolve(
      ctx.filesPort.releaseQuota(spaceId, totalReclaimedBytes),
    ).catch((err: unknown) => {
      ctx.logger.warn(
        `[Quota] Failed to decrement bulk Space quota for project '${spaceId}': ${(err as Error).message}`,
      );
    });
  }

  const filesPort = ctx.filesPort;
  if (typeof filesPort?.releaseBlob === 'function') {
    await mapWithConcurrency(
      blobIdsToRelease,
      CAS_RECLAIM_CONCURRENCY,
      async (blobId) => {
        await Promise.resolve(filesPort.releaseBlob(blobId)).catch(
          () => undefined,
        );
      },
    );
    if (
      typeof filesPort.findBlobByHash === 'function' &&
      hashesToRelease.length > 0
    ) {
      await mapWithConcurrency(
        hashesToRelease,
        CAS_RECLAIM_CONCURRENCY,
        async (hex) => {
          const blob = await Promise.resolve(
            filesPort.findBlobByHash(hex),
          ).catch(() => null);
          if (blob)
            await Promise.resolve(filesPort.releaseBlob(blob.id)).catch(
              () => undefined,
            );
        },
      );
    }
  }
}
