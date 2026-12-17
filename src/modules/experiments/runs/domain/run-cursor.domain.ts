import type {
  CursorSortDirection,
  KeysetSortField,
  RunCursorPayload,
  RunKeysetCursorPayload,
  RunOffsetCursorPayload,
  RunSortField,
  SortDirection,
} from '../../core/types/experiments.type';

export type {
  CursorSortDirection,
  KeysetSortField,
  RunCursorPayload,
  RunKeysetCursorPayload,
  RunOffsetCursorPayload,
};

const MAX_CURSOR_LENGTH = 1024;
const MAX_OFFSET_VALUE = 2_147_483_647;
const KEYSET_FIELDS = new Set<string>([
  'createdAt',
  'updatedAt',
  'durationMs',
  'name',
]);

function isKeysetSortField(value: unknown): value is KeysetSortField {
  return typeof value === 'string' && KEYSET_FIELDS.has(value);
}

function isSortDirection(value: unknown): value is CursorSortDirection {
  return value === 'asc' || value === 'desc';
}

function isValidKeysetValue(
  sortBy: KeysetSortField,
  sortValue: unknown,
): sortValue is string | number {
  if (sortBy === 'durationMs') {
    return typeof sortValue === 'number' && Number.isFinite(sortValue);
  }
  if (sortBy === 'createdAt' || sortBy === 'updatedAt') {
    return (
      typeof sortValue === 'string' &&
      sortValue.length <= 64 &&
      !Number.isNaN(Date.parse(sortValue))
    );
  }
  return typeof sortValue === 'string' && sortValue.length <= 512;
}

/**
 * Encodes a versioned run pagination cursor as an opaque base64url token.
 */
export function encodeRunCursor(payload: RunCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

/**
 * Validates and decodes an opaque run pagination cursor, returning `null` if malformed.
 */
export function decodeRunCursor(raw: string): RunCursorPayload | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > MAX_CURSOR_LENGTH) return null;

  let decodedJson: string;
  try {
    decodedJson = Buffer.from(trimmed, 'base64url').toString('utf8');
  } catch {
    // Reject non-base64url inputs cleanly without throwing domain exceptions
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(decodedJson);
  } catch {
    // Reject malformed JSON payloads cleanly
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  const version = Reflect.get(parsed, 'v');
  const mode = Reflect.get(parsed, 'mode');
  const sortBy = Reflect.get(parsed, 'sortBy');
  const sortDir = Reflect.get(parsed, 'sortDir');
  if (version !== 1 || !isSortDirection(sortDir)) {
    return null;
  }

  if (mode === 'keyset') {
    const id = Reflect.get(parsed, 'id');
    const sortValue = Reflect.get(parsed, 'sortValue');
    if (
      !isKeysetSortField(sortBy) ||
      typeof id !== 'string' ||
      id.trim().length === 0 ||
      id.length > 128 ||
      !isValidKeysetValue(sortBy, sortValue)
    ) {
      return null;
    }
    return { v: 1, mode: 'keyset', sortBy, sortDir, sortValue, id };
  }

  if (mode === 'offset') {
    const offset = Reflect.get(parsed, 'offset');
    if (
      typeof sortBy !== 'string' ||
      sortBy.trim().length === 0 ||
      sortBy.length > 128 ||
      typeof offset !== 'number' ||
      !Number.isInteger(offset) ||
      offset < 0 ||
      offset > MAX_OFFSET_VALUE
    ) {
      return null;
    }
    return { v: 1, mode: 'offset', sortBy, sortDir, offset };
  }

  return null;
}

/**
 * Extracts a JSON-serializable keyset sort boundary value for supported column sorts.
 */
export function extractKeysetSortValue(
  row: {
    createdAt: Date;
    updatedAt: Date;
    durationMs: number | null;
    name: string;
  },
  sortField: KeysetSortField,
): string | number | null {
  if (sortField === 'updatedAt') return row.updatedAt.toISOString();
  if (sortField === 'durationMs') {
    return typeof row.durationMs === 'number' ? row.durationMs : null;
  }
  if (sortField === 'name') return row.name;
  return row.createdAt.toISOString();
}

export function resolveStandardRunCursor(query: {
  sortBy?: RunSortField;
  sortDir?: SortDirection;
  cursor?: string;
  decodedCursor?: RunCursorPayload;
}): {
  sortField: KeysetSortField;
  sortDir: SortDirection;
  decodedCursor?: RunCursorPayload;
} | null {
  const sortField: KeysetSortField =
    query.sortBy === 'updatedAt' ||
    query.sortBy === 'durationMs' ||
    query.sortBy === 'name'
      ? query.sortBy
      : 'createdAt';
  const sortDir: SortDirection = query.sortDir === 'asc' ? 'asc' : 'desc';
  if (!query.cursor) {
    return { sortField, sortDir, decodedCursor: query.decodedCursor };
  }
  const parsed = decodeRunCursor(query.cursor);
  if (!parsed || parsed.sortBy !== sortField || parsed.sortDir !== sortDir) {
    return null;
  }
  return { sortField, sortDir, decodedCursor: parsed };
}

export function buildStandardRunNextCursor(params: {
  hasNextPage: boolean;
  lastItem:
    | {
        id: string;
        createdAt: Date;
        updatedAt: Date;
        durationMs: number | null;
        name: string;
      }
    | undefined;
  sortField: KeysetSortField;
  sortDir: SortDirection;
  skip: number;
  pageCount: number;
}): string | null {
  if (!params.hasNextPage || !params.lastItem) return null;
  const sortValue =
    params.sortField === 'durationMs'
      ? null
      : extractKeysetSortValue(params.lastItem, params.sortField);
  if (sortValue !== null) {
    return encodeRunCursor({
      v: 1,
      mode: 'keyset',
      sortBy: params.sortField,
      sortDir: params.sortDir,
      sortValue,
      id: params.lastItem.id,
    });
  }
  return encodeRunCursor({
    v: 1,
    mode: 'offset',
    sortBy: params.sortField,
    sortDir: params.sortDir,
    offset: params.skip + params.pageCount,
  });
}
