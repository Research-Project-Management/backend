import type { EnrichedAttachedSource } from '../types/access.type';

export interface ResolvedLibrarySourceInfo {
  itemId: string;
  title: string;
  fileId: string | null;
  ragDocId: string | null;
  hasPdf: boolean;
}

export interface ResolvedUploadFileInfo {
  id: string;
  blobId: string | null;
  filename: string | null;
  ragDocId: string | null;
  ragStatus: string | null;
}

function readTrimmed(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function buildEnrichedAttachedSources(
  rawList: unknown[],
  documentIds: string[],
  itemInfoMap: ReadonlyMap<string, ResolvedLibrarySourceInfo>,
  uploadFileMap: ReadonlyMap<string, ResolvedUploadFileInfo>,
): EnrichedAttachedSource[] {
  const enriched: EnrichedAttachedSource[] = [];
  for (const entry of rawList) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as Record<string, unknown>;
    const rawKind = readTrimmed(rec.kind);
    const kind: 'library' | 'upload' | 'paper' =
      rawKind === 'library'
        ? 'library'
        : rawKind === 'paper'
          ? 'paper'
          : 'upload';

    let matched: ResolvedLibrarySourceInfo | undefined;
    if (kind !== 'upload') {
      for (const field of [
        'item_id',
        'itemId',
        'source_id',
        'sourceId',
        'id',
      ]) {
        const candidate = readTrimmed(rec[field]);
        if (candidate && itemInfoMap.has(candidate)) {
          matched = itemInfoMap.get(candidate);
          break;
        }
      }
    }

    if (matched) {
      const isIndexed = Boolean(matched.ragDocId);
      const isEphemeral =
        rec.ephemeral === true ||
        (!isIndexed && matched.hasPdf && rec.ephemeral !== false);
      enriched.push({
        kind: rawKind === 'library' ? 'library' : 'paper',
        title: readTrimmed(rec.title) || matched.title,
        source_id: matched.ragDocId || matched.fileId,
        source_type: 'file',
        item_id: matched.itemId,
        file_id: matched.fileId,
        has_pdf: matched.hasPdf,
        indexed: isIndexed,
        ...(isEphemeral ? { ephemeral: true } : {}),
      });
      continue;
    }

    const rawSourceId = readTrimmed(rec.source_id) ?? readTrimmed(rec.sourceId);
    const itemId = readTrimmed(rec.item_id) ?? readTrimmed(rec.itemId);
    const rawFileId = readTrimmed(rec.file_id) ?? readTrimmed(rec.fileId);
    const rawEntryId = readTrimmed(rec.id);
    const matchedUpload =
      kind === 'upload'
        ? ((rawSourceId ? uploadFileMap.get(rawSourceId) : undefined) ??
          (rawFileId ? uploadFileMap.get(rawFileId) : undefined) ??
          (rawEntryId ? uploadFileMap.get(rawEntryId) : undefined))
        : undefined;

    const resolvedBlobId = matchedUpload?.blobId ?? rawFileId;
    const isUploadIndexed =
      matchedUpload !== undefined
        ? matchedUpload.ragStatus === 'indexed'
        : typeof rec.indexed === 'boolean'
          ? rec.indexed
          : false;
    const sourceId =
      matchedUpload !== undefined
        ? matchedUpload.ragDocId || matchedUpload.blobId || matchedUpload.id
        : rawSourceId;
    const title = readTrimmed(rec.title) ?? matchedUpload?.filename ?? '';
    if (kind !== 'upload' && !sourceId) continue;
    if (!sourceId && !itemId && !resolvedBlobId && !title) continue;

    const rawSourceType =
      readTrimmed(rec.source_type) ?? readTrimmed(rec.sourceType);
    const sourceType: 'upload' | 'file' | null =
      matchedUpload !== undefined && resolvedBlobId
        ? 'file'
        : rawSourceType === 'upload'
          ? 'upload'
          : rawSourceType === 'file'
            ? 'file'
            : null;
    const hasPdf =
      matchedUpload !== undefined
        ? Boolean(resolvedBlobId)
        : typeof rec.has_pdf === 'boolean'
          ? rec.has_pdf
          : typeof rec.hasPdf === 'boolean'
            ? rec.hasPdf
            : Boolean(resolvedBlobId);
    const isUploadEphemeral =
      rec.ephemeral === true ||
      (matchedUpload !== undefined &&
        !isUploadIndexed &&
        Boolean(resolvedBlobId) &&
        rec.ephemeral !== false);

    enriched.push({
      kind,
      title,
      source_id: sourceId,
      source_type: sourceType,
      item_id: itemId,
      file_id: resolvedBlobId,
      has_pdf: hasPdf,
      indexed: isUploadIndexed,
      ...(isUploadEphemeral ? { ephemeral: true } : {}),
    });
  }

  for (const rawDocId of documentIds) {
    const docId = readTrimmed(rawDocId);
    if (!docId) continue;
    const uploadMatch = uploadFileMap.get(docId);
    if (uploadMatch) {
      const sid = uploadMatch.ragDocId || uploadMatch.blobId || uploadMatch.id;
      const alreadyIncluded = enriched.some(
        (s) => s.source_id === sid || s.file_id === uploadMatch.blobId,
      );
      if (!alreadyIncluded) {
        const isIndexed = uploadMatch.ragStatus === 'indexed';
        enriched.push({
          kind: 'upload',
          title: uploadMatch.filename || sid,
          source_id: sid,
          source_type: uploadMatch.blobId ? 'file' : 'upload',
          item_id: null,
          file_id: uploadMatch.blobId,
          has_pdf: Boolean(uploadMatch.blobId),
          indexed: isIndexed,
          ...(!isIndexed && uploadMatch.blobId ? { ephemeral: true } : {}),
        });
      }
      continue;
    }
    const info = itemInfoMap.get(docId);
    if (!info) continue;
    const alreadyIncluded = enriched.some(
      (s) =>
        s.item_id === info.itemId ||
        (info.ragDocId && s.source_id === info.ragDocId) ||
        (info.fileId && s.file_id === info.fileId),
    );
    if (!alreadyIncluded) {
      const isIndexed = Boolean(info.ragDocId);
      enriched.push({
        kind: 'paper',
        title: info.title,
        source_id: info.ragDocId || info.fileId,
        source_type: 'file',
        item_id: info.itemId,
        file_id: info.fileId,
        has_pdf: info.hasPdf,
        indexed: isIndexed,
        ...(!isIndexed && info.hasPdf ? { ephemeral: true } : {}),
      });
    }
  }

  const deduped: EnrichedAttachedSource[] = [];
  const seenKeys = new Set<string>();
  for (const item of enriched) {
    const key = `${item.kind}:${item.item_id ?? ''}:${item.file_id ?? ''}:${item.source_id ?? ''}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    deduped.push(item);
  }
  return deduped;
}
