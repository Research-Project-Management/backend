import { BurnableAnnotation } from '@/modules/library/citation/types/citation.types';
import {
  getNumberField,
  getProp,
  getStringField,
  isRecord,
} from '@/modules/library/core';

export function parseBurnableAnnotations(raw: unknown): BurnableAnnotation[] {
  if (!Array.isArray(raw)) return [];
  const out: BurnableAnnotation[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      pageIndex: getNumberField(item, 'pageIndex') ?? 0,
      pageLabel: getStringField(item, 'pageLabel') ?? null,
      type: getStringField(item, 'type'),
      color: getStringField(item, 'color'),
      quoteText: getStringField(item, 'quoteText'),
      comment: getStringField(item, 'comment'),
      rectCoords: getProp(item, 'rectCoords'),
    });
  }
  return out;
}

export function createExportByKeysResponse(params: {
  content: string;
  count: number;
  filename: string;
  foundKeys: string[];
  missingKeys: string[];
}): {
  content: string;
  count: number;
  itemCount: number;
  filename: string;
  foundKeys: string[];
  missingKeys: string[];
} {
  const res = {
    content: params.content,
    count: params.count,
    itemCount: params.count,
    filename: params.filename,
    foundKeys: params.foundKeys,
    missingKeys: params.missingKeys,
  };
  Object.defineProperties(res, {
    itemCount: { value: params.count, enumerable: false, configurable: true },
    filename: { value: params.filename, enumerable: false, configurable: true },
  });
  return res;
}

export interface PdfAttachmentCandidate {
  id: string;
  mimeType?: string | null;
  filename?: string | null;
  fileId?: string | null;
  attachmentType?: string | null;
  annotations?: unknown;
}

export function isPdfAttachmentCandidate(att: PdfAttachmentCandidate): boolean {
  const mime = (att.mimeType || '').trim().toLowerCase();
  const attType = getStringField(att, 'attachmentType') || '';
  const fname = getStringField(att, 'filename') || '';
  return (
    mime === 'application/pdf' ||
    /\.pdf$/i.test(fname) ||
    attType === 'primary_pdf'
  );
}

export function selectPdfAttachmentForExport<T extends PdfAttachmentCandidate>(
  attachments: T[],
  attachmentId?: string,
  allowNonPdfBufferOverride: boolean = false,
): { attachment?: T; notFoundMessage?: string } {
  if (attachmentId) {
    const matched = attachments.find((a) => a.id === attachmentId);
    if (!matched) {
      return {
        notFoundMessage: `Attachment ${attachmentId} not found for this item`,
      };
    }
    if (!allowNonPdfBufferOverride && !isPdfAttachmentCandidate(matched)) {
      return {
        notFoundMessage: `Attachment ${attachmentId} is not a PDF document`,
      };
    }
    return { attachment: matched };
  }
  const resolved =
    attachments.find(
      (a) =>
        getStringField(a, 'attachmentType') === 'primary_pdf' &&
        isPdfAttachmentCandidate(a),
    ) || attachments.find((a) => isPdfAttachmentCandidate(a));
  return { attachment: resolved };
}
