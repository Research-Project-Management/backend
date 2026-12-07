/**
 * Pure runtime type guards and unknown/JSON extractors for the Library module.
 * Zero framework or ORM imports so all layers (including domain/) can use it.
 */

export type SafeJsonValue =
  | string
  | number
  | boolean
  | { [key: string]: SafeJsonValue | null }
  | Array<SafeJsonValue | null>;

export type SafeJsonObject = { [key: string]: SafeJsonValue | null };

export function toJsonValue(value: unknown): SafeJsonValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((item) => toJsonValue(item));
  }
  if (isRecord(value)) {
    const out: SafeJsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = toJsonValue(v);
      }
    }
    return out;
  }
  return null;
}

export function toJsonObject(value: unknown): SafeJsonObject {
  if (!isRecord(value)) return {};
  const out: SafeJsonObject = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) {
      out[k] = toJsonValue(v);
    }
  }
  return out;
}

export function parseJsonUnknown(raw: string): unknown {
  return JSON.parse(raw);
}

export function getRecordField(
  value: unknown,
  key: string,
): Record<string, unknown> | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return isRecord(field) ? field : undefined;
}

export function getProp(value: unknown, key: string): unknown {
  if (typeof value !== 'object' || value === null) return undefined;
  return Reflect.get(value, key);
}

export function callOptionalMethod(
  target: unknown,
  methodName: string,
  args: unknown[] = [],
): unknown {
  const fn = getProp(target, methodName);
  if (typeof fn !== 'function') return undefined;
  return Reflect.apply(fn, target, args);
}

export function isAsyncIterable(
  value: unknown,
): value is AsyncIterable<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    Symbol.asyncIterator in value &&
    typeof value[Symbol.asyncIterator] === 'function'
  );
}

export function getCountAll(value: unknown): number {
  const countObj = getProp(value, '_count');
  const allVal = getProp(countObj, '_all');
  return typeof allVal === 'number' ? allVal : 0;
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function asRecord(value: unknown): Record<string, unknown> {
  return isRecord(value) ? value : {};
}

export function getStringField(
  value: unknown,
  key: string,
): string | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'string' ? field : undefined;
}

export function getNumberField(
  value: unknown,
  key: string,
): number | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'number' && Number.isFinite(field)
    ? field
    : undefined;
}

export function getBooleanField(
  value: unknown,
  key: string,
): boolean | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return typeof field === 'boolean' ? field : undefined;
}

export function getArrayField(
  value: unknown,
  key: string,
): unknown[] | undefined {
  if (!isRecord(value)) return undefined;
  const field = value[key];
  return Array.isArray(field) ? field : undefined;
}

export function toStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

export function toSafeString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return String(value);
  }
  return fallback;
}

export function getErrorMessage(err: unknown, fallback = ''): string {
  if (err instanceof Error && err.message) return err.message;
  const msg = getStringField(err, 'message');
  if (msg && msg.length > 0) return msg;
  if (typeof err === 'string' && err.length > 0) return err;
  return fallback;
}

export function getErrorCode(err: unknown): string | undefined {
  return getStringField(err, 'code');
}

export function getErrorStatus(err: unknown): number | undefined {
  return getNumberField(err, 'status') ?? getNumberField(err, 'statusCode');
}
