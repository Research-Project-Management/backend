import {
  AnnotationType,
  RectCoords,
  CreateAnnotationData,
  UpdateAnnotationData,
} from '@/modules/library/core/types/extraction.types';
import { normalizeTags } from '@/modules/library/core/domain/tag.domain';
import { isRecord } from '@/modules/library/core/domain/type-guards.domain';

const DEFAULT_ANNOTATION_COLOR = '#ffd400';
const HEX_COLOR_REGEX = /^#([A-Fa-f0-9]{6}|[A-Fa-f0-9]{3})$/;

import {
  SVG_PATH_DATA_REGEX,
  extractTopLeftAnchor,
  normalizeRectCoordsToBoxes,
  type NormalizedRectBox,
} from '@/modules/library/core/domain/annotation-coords.domain';

export {
  extractTopLeftAnchor,
  normalizeRectCoordsToBoxes,
  type NormalizedRectBox,
};

export class AnnotationNormalizer {
  /**
   * Validates and normalizes hex color strings to lowercase canonical form.
   */
  normalizeColor(color?: string | null): string {
    if (!color || typeof color !== 'string') {
      return DEFAULT_ANNOTATION_COLOR;
    }
    const clean = color.trim();
    return HEX_COLOR_REGEX.test(clean)
      ? clean.toLowerCase()
      : DEFAULT_ANNOTATION_COLOR;
  }

  /**
   * Validates whether rectCoords matches standard PDF rectangle format [x1, y1, x2, y2]
   * or an array of normalized bounding box objects [{ x1, y1, x2, y2, width?, height? }].
   * Normalizes bounding box order so x1 <= x2 and y1 <= y2.
   */
  normalizeCoords(coords: unknown):
    | RectCoords
    | Array<{
        x1: number;
        y1: number;
        x2: number;
        y2: number;
        width: number;
        height: number;
      }>
    | null {
    const normalizedInput =
      !Array.isArray(coords) && isRecord(coords) ? [coords] : coords;
    if (!Array.isArray(normalizedInput) || normalizedInput.length === 0) {
      return null;
    }

    // Format 1: 4-number tuple [x1, y1, x2, y2]
    if (
      normalizedInput.length === 4 &&
      normalizedInput.every(
        (c) => typeof c === 'number' || typeof c === 'string',
      )
    ) {
      const numeric = normalizedInput.map((c) => Number(c));
      if (numeric.some((n) => isNaN(n) || !isFinite(n))) {
        return null;
      }

      const [rawX1, rawY1, rawX2, rawY2] = numeric;
      const x1 = Math.min(rawX1, rawX2);
      const x2 = Math.max(rawX1, rawX2);
      const y1 = Math.min(rawY1, rawY2);
      const y2 = Math.max(rawY1, rawY2);

      return [x1, y1, x2, y2] as RectCoords;
    }

    // Format 2: Array of rect objects [{ x1, y1, x2?, y2?, width?, height? }]
    const normalizedRects: Array<{
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      width: number;
      height: number;
    }> = [];

    for (const item of normalizedInput) {
      if (!isRecord(item)) {
        return null;
      }
      const r = item;
      const rawX1 = Number(r.x1 ?? r.x);
      const rawY1 = Number(r.y1 ?? r.y);
      const rawX2 =
        r.x2 !== undefined
          ? Number(r.x2)
          : r.width !== undefined
            ? rawX1 + Number(r.width)
            : NaN;
      const rawY2 =
        r.y2 !== undefined
          ? Number(r.y2)
          : r.height !== undefined
            ? rawY1 + Number(r.height)
            : NaN;

      if ([rawX1, rawY1, rawX2, rawY2].some((n) => isNaN(n) || !isFinite(n))) {
        return null;
      }

      const x1 = Math.min(rawX1, rawX2);
      const x2 = Math.max(rawX1, rawX2);
      const y1 = Math.min(rawY1, rawY2);
      const y2 = Math.max(rawY1, rawY2);

      const extraProps: Record<string, unknown> = {};
      if (Array.isArray(r.paths)) {
        const sanitizedPaths: Array<number[][] | string> = [];
        const maxPaths = Math.min(r.paths.length, 256);
        for (let pIdx = 0; pIdx < maxPaths; pIdx++) {
          const stroke = r.paths[pIdx];
          if (typeof stroke === 'string') {
            const trimmedStroke = stroke.trim();
            if (
              trimmedStroke.length > 0 &&
              trimmedStroke.length <= 32_768 &&
              SVG_PATH_DATA_REGEX.test(trimmedStroke)
            ) {
              sanitizedPaths.push(trimmedStroke);
            }
            continue;
          }
          if (!Array.isArray(stroke)) continue;
          const sanitizedStroke: number[][] = [];
          const maxPts = Math.min(stroke.length, 1024);
          for (let ptIdx = 0; ptIdx < maxPts; ptIdx++) {
            const pt = stroke[ptIdx];
            if (Array.isArray(pt) && pt.length >= 2) {
              const px = Number(pt[0]);
              const py = Number(pt[1]);
              if (Number.isFinite(px) && Number.isFinite(py)) {
                sanitizedStroke.push([px, py]);
              }
            }
          }
          if (sanitizedStroke.length > 0) {
            sanitizedPaths.push(sanitizedStroke);
          }
        }
        if (sanitizedPaths.length > 0) {
          extraProps.paths = sanitizedPaths;
        }
      }
      if (
        typeof r.imageDataUrl === 'string' &&
        r.imageDataUrl.length <= 500_000 &&
        r.imageDataUrl.startsWith('data:image/')
      ) {
        extraProps.imageDataUrl = r.imageDataUrl;
      }

      normalizedRects.push({
        x1,
        y1,
        x2,
        y2,
        width: x2 - x1,
        height: y2 - y1,
        ...extraProps,
      });
    }

    return normalizedRects.length > 0 ? normalizedRects : null;
  }

  /**
   * Normalizes annotation quote text, removing excessive whitespace and CRLF.
   */
  normalizeQuote(text?: string | null): string {
    if (!text || typeof text !== 'string') return '';
    return (
      text
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, (c) => (c === '\n' || c === '\t' ? c : ''))
        .trim()
        .replace(/\r\n/g, '\n')
    );
  }

  /**
   * Normalizes and sanitizes annotation comment string.
   */
  normalizeComment(comment?: string | null): string {
    if (!comment || typeof comment !== 'string') return '';
    return (
      comment
        .replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '')
        .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
        .replace(/<[^>]+>/g, '')
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
    );
  }

  /**
   * Safely parses and normalizes annotation type string into AnnotationType enum.
   */
  parseType(type?: string | null): AnnotationType;
  parseType<T extends AnnotationType | null>(
    type: string | null | undefined,
    fallback: T,
  ): AnnotationType | T;
  parseType(
    type?: string | null,
    fallback: AnnotationType | null = AnnotationType.highlight,
  ): AnnotationType | null {
    if (!type || typeof type !== 'string') {
      return fallback;
    }
    const normalized = type.trim().toLowerCase();
    if (
      normalized === 'box' ||
      normalized === 'area' ||
      normalized === 'square' ||
      normalized === 'circle' ||
      normalized === 'line' ||
      normalized === 'rect'
    ) {
      return AnnotationType.rect;
    }
    if (normalized === 'image') {
      return AnnotationType.image;
    }
    if (
      normalized === 'strike' ||
      normalized === 'strikeout' ||
      normalized === 'strikethrough'
    ) {
      return AnnotationType.strike;
    }
    if (normalized === 'squiggly') {
      return AnnotationType.underline;
    }
    if (normalized === 'caret' || normalized === 'sticky') {
      return AnnotationType.note;
    }
    if (normalized === 'text' || normalized === 'freetext') {
      return AnnotationType.text;
    }
    if (
      normalized === 'ink' ||
      normalized === 'drawing' ||
      normalized === 'pen'
    ) {
      return AnnotationType.ink;
    }
    const directMap: Record<string, AnnotationType> = {
      highlight: AnnotationType.highlight,
      underline: AnnotationType.underline,
      strike: AnnotationType.strike,
      note: AnnotationType.note,
      rect: AnnotationType.rect,
      image: AnnotationType.image,
      text: AnnotationType.text,
      ink: AnnotationType.ink,
    };
    if (normalized in directMap) {
      return directMap[normalized];
    }
    return fallback;
  }

  /**
   * Normalizes annotation tags array using canonical tag normalizer.
   */
  normalizeTags(tags?: unknown): string[] {
    if (!Array.isArray(tags)) return [];
    return normalizeTags(
      tags.filter((t): t is string => typeof t === 'string'),
      { allowManualAcademicTerms: true },
    );
  }

  normalizePageLabel(pageLabel?: string | null): string {
    if (!pageLabel || typeof pageLabel !== 'string') return '';

    return (
      pageLabel
        // eslint-disable-next-line no-control-regex
        .replace(/[\x00-\x1F\x7F]/g, '')
        .trim()
        .slice(0, 64)
    );
  }

  /**
   * Normalizes complete CreateAnnotationData payload.
   */
  normalizeCreateData<
    T extends Omit<CreateAnnotationData, 'attachmentId' | 'authorId'> & {
      attachmentId?: string;
      authorId?: string;
    },
  >(data: T) {
    return {
      ...data,
      pageLabel: this.normalizePageLabel(data.pageLabel),
      color: this.normalizeColor(data.color),
      quoteText: this.normalizeQuote(data.quoteText),
      comment: this.normalizeComment(data.comment),
      tags: this.normalizeTags(data.tags),
      rectCoords:
        data.rectCoords !== undefined
          ? this.normalizeCoords(data.rectCoords)
          : null,
      type: this.parseType(data.type),
    };
  }

  /**
   * Normalizes complete UpdateAnnotationData payload.
   */
  normalizeUpdateData(data: UpdateAnnotationData) {
    const payload: Partial<UpdateAnnotationData> = { ...data };

    if (data.type !== undefined) {
      payload.type = this.parseType(data.type);
    }
    if (data.pageLabel !== undefined) {
      payload.pageLabel = this.normalizePageLabel(data.pageLabel);
    }
    if (data.color !== undefined) {
      payload.color = this.normalizeColor(data.color);
    }
    if (data.quoteText !== undefined) {
      payload.quoteText = this.normalizeQuote(data.quoteText);
    }
    if (data.comment !== undefined) {
      payload.comment = this.normalizeComment(data.comment);
    }
    if (data.tags !== undefined) {
      payload.tags = this.normalizeTags(data.tags);
    }
    if (data.rectCoords !== undefined) {
      payload.rectCoords = this.normalizeCoords(data.rectCoords);
    }

    return payload;
  }
}

export interface PdfTextSpanItem {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
  hasEOL?: boolean;
}

function toNumericArray(value: unknown): number[] | null {
  if (Array.isArray(value)) return value.map(Number);
  if (
    value instanceof Float32Array ||
    value instanceof Float64Array ||
    value instanceof Int32Array ||
    value instanceof Uint32Array ||
    value instanceof Int16Array ||
    value instanceof Uint16Array ||
    value instanceof Int8Array ||
    value instanceof Uint8Array
  ) {
    return Array.from(value);
  }
  return null;
}

export function parseNormalizedPdfRects(
  quadPoints: unknown,
  rect: number[] | undefined,
  pageWidth: number,
  pageHeight: number,
  originX = 0,
  originY = pageHeight,
): NormalizedRectBox[] {
  const toNormalizedRect = (
    rx1: number,
    ry1: number,
    rx2: number,
    ry2: number,
  ): NormalizedRectBox | null => {
    const minX = Math.min(rx1, rx2);
    const maxX = Math.max(rx1, rx2);
    const minY = Math.min(ry1, ry2);
    const maxY = Math.max(ry1, ry2);
    const normX1 = Math.max(0, Math.min(1, (minX - originX) / pageWidth));
    const normY1 = Math.max(0, Math.min(1, (originY - maxY) / pageHeight));
    const normW = Math.min(1 - normX1, Math.max(0, (maxX - minX) / pageWidth));
    const normH = Math.min(1 - normY1, Math.max(0, (maxY - minY) / pageHeight));
    if (normW <= 0.001 || normH <= 0.001) return null;
    return {
      x1: normX1,
      y1: normY1,
      x2: normX1 + normW,
      y2: normY1 + normH,
      width: normW,
      height: normH,
    };
  };

  const rects: NormalizedRectBox[] = [];
  const nums = toNumericArray(quadPoints);
  if (
    nums &&
    nums.length >= 8 &&
    nums.length % 8 === 0 &&
    nums.every((n) => Number.isFinite(n))
  ) {
    for (let i = 0; i <= nums.length - 8; i += 8) {
      const xs = [nums[i], nums[i + 2], nums[i + 4], nums[i + 6]];
      const ys = [nums[i + 1], nums[i + 3], nums[i + 5], nums[i + 7]];
      const normalized = toNormalizedRect(
        Math.min(...xs),
        Math.min(...ys),
        Math.max(...xs),
        Math.max(...ys),
      );
      if (normalized) rects.push(normalized);
    }
  }
  if (rects.length > 0) return rects;

  if (rect && Array.isArray(rect) && rect.length >= 4) {
    const fallback = toNormalizedRect(rect[0], rect[1], rect[2], rect[3]);
    if (fallback) return [fallback];
  }
  return [];
}

export function extractPdfUnderlyingText(
  items: PdfTextSpanItem[],
  normalizedRects: NormalizedRectBox[],
  pageWidth: number,
  pageHeight: number,
): string {
  if (!items || items.length === 0 || normalizedRects.length === 0) return '';

  let minRx1 = Infinity;
  let minRy1 = Infinity;
  let maxRx2 = -Infinity;
  let maxRy2 = -Infinity;
  for (const r of normalizedRects) {
    if (r.x1 < minRx1) minRx1 = r.x1;
    if (r.y1 < minRy1) minRy1 = r.y1;
    if (r.x2 > maxRx2) maxRx2 = r.x2;
    if (r.y2 > maxRy2) maxRy2 = r.y2;
  }

  const matchedChunks: string[] = [];
  for (const item of items) {
    const text = item.str;
    if (!text || !text.trim()) continue;
    const tr = item.transform;
    if (!Array.isArray(tr) || tr.length < 6) continue;

    const pdfX = tr[4] || 0;
    const pdfY = tr[5] || 0;
    const fontHeight =
      Math.abs((item.height ?? 0) || tr[3] || tr[0] || 10) || 10;
    const itemWidth = Math.max(
      1,
      Math.abs((item.width ?? 0) || text.length * (fontHeight * 0.5)),
    );

    const ix1 = Math.max(0, pdfX / pageWidth);
    const ix2 = Math.min(1, (pdfX + itemWidth) / pageWidth);
    const iy1 = Math.max(0, (pageHeight - (pdfY + fontHeight)) / pageHeight);
    const iy2 = Math.min(
      1,
      (pageHeight - pdfY + fontHeight * 0.25) / pageHeight,
    );
    if (ix2 < minRx1 || ix1 > maxRx2 || iy2 < minRy1 || iy1 > maxRy2) continue;

    const intersects = normalizedRects.some((r) => {
      const overlapX = Math.min(ix2, r.x2) - Math.max(ix1, r.x1);
      const overlapY = Math.min(iy2, r.y2) - Math.max(iy1, r.y1);
      if (overlapX <= 0 || overlapY <= 0) return false;
      const itemHeightNorm = Math.max(0.001, iy2 - iy1);
      return overlapY >= itemHeightNorm * 0.25;
    });
    if (intersects) matchedChunks.push(text.trim());
  }

  return matchedChunks.join(' ').replace(/\s+/g, ' ').trim();
}

export function formatPdfAnnotationColor(
  colorArr?: number[],
  type?: AnnotationType,
): string {
  if (!colorArr || !Array.isArray(colorArr) || colorArr.length < 3) {
    if (type === AnnotationType.strike) return '#ff6666';
    if (type === AnnotationType.underline) return '#2ea8e5';
    if (type === AnnotationType.rect) return '#5fb236';
    return '#ffd400';
  }
  const hasFloat = colorArr.some((c) => c > 0 && c <= 1);
  const r = Math.round(
    hasFloat && colorArr[0] <= 1 ? colorArr[0] * 255 : colorArr[0],
  );
  const g = Math.round(
    hasFloat && colorArr[1] <= 1 ? colorArr[1] * 255 : colorArr[1],
  );
  const b = Math.round(
    hasFloat && colorArr[2] <= 1 ? colorArr[2] * 255 : colorArr[2],
  );
  const hex = (val: number) =>
    Math.max(0, Math.min(255, val)).toString(16).padStart(2, '0');
  return `#${hex(r)}${hex(g)}${hex(b)}`;
}
