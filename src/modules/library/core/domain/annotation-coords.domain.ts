/**
 * Pure annotation bounding-box coordinate normalization shared across
 * library Bounded Contexts (catalog reader-bootstrap & extraction annotations).
 */

import { getProp, isRecord } from './type-guards.domain';

export interface NormalizedRectBox {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  width: number;
  height: number;
  paths?: Array<number[][] | string>;
  imageDataUrl?: string;
}

export const SVG_PATH_DATA_REGEX = /^[MLCQZmlcqz0-9.,\s+-]+$/;

function extractFourNumbers(
  arr: unknown[],
  requireFinite: boolean,
): [number, number, number, number] | null {
  if (arr.length !== 4) return null;
  const [a, b, c, d] = arr;
  if (
    typeof a === 'number' &&
    typeof b === 'number' &&
    typeof c === 'number' &&
    typeof d === 'number' &&
    (!requireFinite ||
      (Number.isFinite(a) &&
        Number.isFinite(b) &&
        Number.isFinite(c) &&
        Number.isFinite(d)))
  ) {
    return [a, b, c, d];
  }
  return null;
}

/**
 * Extracts canonical top-left anchor { x1, y1 } from either a 4-number tuple [x1, y1, x2, y2],
 * an array of rect objects [{ x1, y1, ... }], or a single rect object.
 */
export function extractTopLeftAnchor(
  rectCoords: unknown,
): { x1: number; y1: number } | null {
  if (!rectCoords) return null;
  if (Array.isArray(rectCoords)) {
    if (rectCoords.length === 0) return null;
    const tuple = extractFourNumbers(rectCoords, true);
    if (tuple) {
      const [x1, y1, x2, y2] = tuple;
      return { x1: Math.min(x1, x2), y1: Math.min(y1, y2) };
    }
    const first: unknown = rectCoords[0];
    if (isRecord(first)) {
      const rawX = Number(first.x1 ?? first.x);
      const rawY = Number(first.y1 ?? first.y);
      if (Number.isFinite(rawX) && Number.isFinite(rawY)) {
        return { x1: rawX, y1: rawY };
      }
      if (Array.isArray(first.points) && first.points.length > 0) {
        const p0: unknown = first.points[0];
        const px = Array.isArray(p0) ? Number(p0[0]) : Number(getProp(p0, 'x'));
        const py = Array.isArray(p0) ? Number(p0[1]) : Number(getProp(p0, 'y'));
        if (Number.isFinite(px) && Number.isFinite(py)) {
          return { x1: px, y1: py };
        }
      }
    }
    return null;
  }
  if (isRecord(rectCoords)) {
    const rawX = Number(rectCoords.x1 ?? rectCoords.x);
    const rawY = Number(rectCoords.y1 ?? rectCoords.y);
    if (Number.isFinite(rawX) && Number.isFinite(rawY)) {
      return { x1: rawX, y1: rawY };
    }
  }
  return null;
}

/**
 * Normalizes a single rect item (4-number tuple or object) into a canonical NormalizedRectBox.
 */
function normalizeSingleRectBox(item: unknown): NormalizedRectBox | null {
  const tuple = Array.isArray(item) ? extractFourNumbers(item, false) : null;
  if (tuple) {
    const [x1, y1, x2, y2] = tuple;
    return {
      x1,
      y1,
      x2,
      y2,
      width: Math.max(0, x2 - x1),
      height: Math.max(0, y2 - y1),
    };
  }
  if (isRecord(item)) {
    const r = item;
    const x1 =
      typeof r.x1 === 'number'
        ? r.x1
        : typeof r.x === 'number'
          ? r.x
          : undefined;
    const y1 =
      typeof r.y1 === 'number'
        ? r.y1
        : typeof r.y === 'number'
          ? r.y
          : undefined;
    const w = typeof r.width === 'number' ? r.width : undefined;
    const h = typeof r.height === 'number' ? r.height : undefined;
    const x2 =
      typeof r.x2 === 'number'
        ? r.x2
        : x1 !== undefined && w !== undefined
          ? x1 + w
          : undefined;
    const y2 =
      typeof r.y2 === 'number'
        ? r.y2
        : y1 !== undefined && h !== undefined
          ? y1 + h
          : undefined;
    if (
      x1 !== undefined &&
      y1 !== undefined &&
      x2 !== undefined &&
      y2 !== undefined
    ) {
      const extra: Partial<NormalizedRectBox> = {};
      if (Array.isArray(r.paths)) {
        extra.paths = r.paths.filter(
          (p): p is number[][] | string =>
            typeof p === 'string' ||
            (Array.isArray(p) &&
              p.every(
                (seg) =>
                  Array.isArray(seg) && seg.every((v) => typeof v === 'number'),
              )),
        );
      }
      if (
        typeof r.imageDataUrl === 'string' &&
        r.imageDataUrl.length <= 500_000
      ) {
        extra.imageDataUrl = r.imageDataUrl;
      }
      return {
        x1,
        y1,
        x2,
        y2,
        width: w ?? Math.max(0, x2 - x1),
        height: h ?? Math.max(0, y2 - y1),
        ...extra,
      };
    }
  }
  return null;
}

/**
 * Normalizes arbitrary rectCoords JSON into an array of NormalizedRectBox objects.
 */
export function normalizeRectCoordsToBoxes(rc: unknown): NormalizedRectBox[] {
  const rects: NormalizedRectBox[] = [];
  if (Array.isArray(rc)) {
    if (rc.length === 4 && rc.every((n) => typeof n === 'number')) {
      const single = normalizeSingleRectBox(rc);
      if (single) rects.push(single);
    } else {
      for (const entry of rc) {
        const mapped = normalizeSingleRectBox(entry);
        if (mapped) rects.push(mapped);
      }
    }
  } else if (rc && typeof rc === 'object') {
    const single = normalizeSingleRectBox(rc);
    if (single) rects.push(single);
  }
  return rects;
}

/**
 * AnnotationNormalizer — Deep Module for annotation payload formatting,
 * coordinate bounding box validation, and sanitize processing.
 */
