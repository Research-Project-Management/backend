/**
 * modules/pages/docstore/services/doc-cold-archive.helper.ts
 * S3 cold-tier Gzip encoding/decoding, single-flight hydration, and bulk archival helpers.
 */

import { Logger } from '@nestjs/common';
import { Readable } from 'stream';
import * as zlib from 'zlib';
import { promisify } from 'util';
import { mapWithConcurrency } from '@/core';
import { computeContentMd5 } from '../domain/doc-hasher';
import {
  DocNotFoundError,
  Md5MismatchError,
  NullByteDetectedError,
} from '../domain/doc.errors';
import { IDocPersistor } from '../domain/doc.ports';
import { DocRanges } from '../domain/doc-range';
import { TextDoc } from '../domain/text-doc.entity';
import { DocstoreRepository } from '../repositories/docstore.repository';

const gunzipAsync = promisify(zlib.gunzip);
const gzipAsync = promisify(zlib.gzip);
export const COLD_HYDRATION_CONCURRENCY = 8;

export interface ColdArchiveContext {
  readonly logger: Logger;
  readonly docRepository: DocstoreRepository;
  readonly docPersistor: IDocPersistor;
  readonly inflightUnarchives: Map<string, Promise<TextDoc>>;
}

export function buildArchiveStorageKeyHelper(projectId: string, docId: string, rev: number): string {
  return `${projectId}/${docId}-${rev}.json`;
}

async function readStreamToBuffer(stream: Readable): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  return Buffer.concat(chunks);
}

export async function decodeArchivedPayloadHelper(
  rawBuffer: Buffer,
): Promise<{ lines: string[]; ranges?: DocRanges }> {
  const jsonStr =
    rawBuffer.length >= 2 && rawBuffer[0] === 0x1f && rawBuffer[1] === 0x8b
      ? (await gunzipAsync(rawBuffer)).toString('utf8')
      : rawBuffer.toString('utf8');
  const parsed = JSON.parse(jsonStr) as { lines?: unknown; ranges?: DocRanges };
  return {
    lines: Array.isArray(parsed.lines)
      ? parsed.lines.filter((x): x is string => typeof x === 'string')
      : [],
    ranges: parsed.ranges,
  };
}

export async function encodeArchivePayloadHelper(payloadJson: string): Promise<{
  buffer: Buffer;
  sourceMd5: string;
  compressed: boolean;
}> {
  const rawBuffer = Buffer.from(payloadJson, 'utf8');
  const shouldCompress =
    process.env.DOCSTORE_ARCHIVE_GZIP !== 'false' && rawBuffer.byteLength >= 4096;
  const finalBuffer = shouldCompress ? await gzipAsync(rawBuffer) : rawBuffer;
  return {
    buffer: finalBuffer,
    sourceMd5: computeContentMd5(finalBuffer),
    compressed: shouldCompress,
  };
}

export function serializeArchivePayloadHelper(doc: TextDoc): string {
  const payload = JSON.stringify({ lines: doc.lines, ranges: doc.ranges, schema_v: 1 });
  if (payload.indexOf('\u0000') !== -1) {
    throw new NullByteDetectedError(`Null byte detected when archiving doc ${doc.id}`);
  }
  return payload;
}

export async function hydrateColdTierDocHelper(
  ctx: ColdArchiveContext,
  projectId: string,
  doc: TextDoc,
): Promise<TextDoc> {
  if (!doc.inStorage || !doc.storageKey) return doc;
  const inflightKey = `${projectId}:${doc.id}`;
  const existingInflight = ctx.inflightUnarchives.get(inflightKey);
  if (existingInflight) return existingInflight;

  const storageKey = doc.storageKey;
  const unarchiveTask = (async (): Promise<TextDoc> => {
    ctx.logger.log(`Hydrating cold-tier document ${doc.id} from key ${storageKey}`);
    const stream = await ctx.docPersistor.getObjectStream(storageKey);
    const expectedMd5 = await ctx.docPersistor.getObjectMd5Hash(storageKey);
    const rawBuffer = await readStreamToBuffer(stream);
    const actualMd5 = computeContentMd5(rawBuffer);

    if (expectedMd5 && actualMd5 !== expectedMd5) {
      throw new Md5MismatchError('MD5 mismatch during document unarchival', {
        key: storageKey,
        sourceMd5: expectedMd5,
        actualMd5,
      });
    }

    const decoded = await decodeArchivedPayloadHelper(rawBuffer);
    const unarchived = await ctx.docRepository.unarchiveDoc(
      projectId,
      doc.id,
      decoded.lines,
      decoded.ranges || { changes: [], comments: [] },
    );
    if (ctx.docPersistor?.deleteObject) {
      await Promise.resolve(ctx.docPersistor.deleteObject(storageKey)).catch(() => undefined);
    }
    return unarchived;
  })();

  ctx.inflightUnarchives.set(inflightKey, unarchiveTask);
  try {
    return await unarchiveTask;
  } finally {
    ctx.inflightUnarchives.delete(inflightKey);
  }
}

export async function peekArchivedDocHelper(
  docPersistor: IDocPersistor,
  doc: TextDoc,
): Promise<{ doc: TextDoc; status: 'active' | 'archived' }> {
  if (!doc.inStorage) return { doc, status: 'active' };
  if (!doc.storageKey) return { doc, status: 'archived' };

  const rawBuffer = await readStreamToBuffer(await docPersistor.getObjectStream(doc.storageKey));
  const decoded = await decodeArchivedPayloadHelper(rawBuffer);
  const peekedDoc = new TextDoc({
    id: doc.id,
    projectId: doc.projectId,
    path: doc.path,
    lines: decoded.lines,
    rev: doc.rev,
    version: doc.version,
    ranges: decoded.ranges || doc.ranges,
    hash: doc.hash,
    sizeBytes: doc.sizeBytes,
    inStorage: true,
    storageKey: doc.storageKey,
    deleted: doc.deleted,
    deletedAt: doc.deletedAt,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  });
  return { doc: peekedDoc, status: 'archived' };
}

export async function persistArchivedPayloadHelper(
  ctx: ColdArchiveContext,
  projectId: string,
  doc: TextDoc,
  payload: string,
  clearLines: boolean,
  encodeFn: (payloadJson: string) => Promise<{ buffer: Buffer; sourceMd5: string }>,
  keyFn: (projectId: string, docId: string, rev: number) => string,
): Promise<boolean> {
  const key = keyFn(projectId, doc.id, doc.rev);
  const { buffer, sourceMd5 } = await encodeFn(payload);
  await ctx.docPersistor.sendStream(key, Readable.from(buffer), { sourceMd5 });
  const archived = await ctx.docRepository.markAsArchived(projectId, doc.id, key, doc.rev, clearLines);
  if (!archived) {
    await Promise.resolve(ctx.docPersistor.deleteObject(key)).catch(() => undefined);
    ctx.logger.warn(`Skipped marking document ${doc.id} as archived due to concurrent rev modification`);
  }
  return archived;
}

export async function archiveSingleDocHelper(
  ctx: ColdArchiveContext,
  projectId: string,
  docId: string,
  encodeFn: (payloadJson: string) => Promise<{ buffer: Buffer; sourceMd5: string }>,
  keyFn: (projectId: string, docId: string, rev: number) => string,
): Promise<void> {
  const doc = await ctx.docRepository.getDoc(projectId, docId);
  if (!doc) throw new DocNotFoundError(docId);
  if (doc.inStorage) return;

  const clearLines = ctx.docPersistor.isDurableStorageConfigured
    ? ctx.docPersistor.isDurableStorageConfigured()
    : true;
  if (await persistArchivedPayloadHelper(ctx, projectId, doc, serializeArchivePayloadHelper(doc), clearLines, encodeFn, keyFn)) {
    ctx.logger.log(`Archived single document ${docId} to S3 cold tier`);
  }
}

export async function archiveAllProjectDocsHelper(
  ctx: ColdArchiveContext,
  projectId: string,
  encodeFn: (payloadJson: string) => Promise<{ buffer: Buffer; sourceMd5: string }>,
  keyFn: (projectId: string, docId: string, rev: number) => string,
): Promise<number> {
  const docs = await ctx.docRepository.getAllDocs(projectId);
  const clearLines = ctx.docPersistor.isDurableStorageConfigured
    ? ctx.docPersistor.isDurableStorageConfigured()
    : true;
  const payloads = docs
    .filter((doc) => !doc.inStorage)
    .map((doc) => ({ doc, payload: serializeArchivePayloadHelper(doc) }));
  const results = await mapWithConcurrency(
    payloads,
    COLD_HYDRATION_CONCURRENCY,
    async ({ doc, payload }) =>
      (await persistArchivedPayloadHelper(ctx, projectId, doc, payload, clearLines, encodeFn, keyFn)) ? 1 : 0,
  );
  const count = results.reduce<number>((sum, v) => sum + v, 0);
  ctx.logger.log(`Archived ${count} documents for project ${projectId} to S3 cold tier`);
  return count;
}
