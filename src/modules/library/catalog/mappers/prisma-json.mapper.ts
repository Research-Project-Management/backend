import { Prisma } from '@prisma/client';
import {
  isRecord,
  toSafeString,
} from '@/modules/library/core/domain/type-guards.domain';

export function toInputJsonValue(value: unknown): Prisma.InputJsonValue {
  if (
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((entry): Prisma.InputJsonValue | null =>
      entry === null || entry === undefined ? null : toInputJsonValue(entry),
    );
  }
  if (isRecord(value)) {
    const out: { [key: string]: Prisma.InputJsonValue | null } = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined) continue;
      out[k] = v === null ? null : toInputJsonValue(v);
    }
    return out;
  }
  return toSafeString(value);
}

export function toNullableInputJsonValue(
  value: unknown,
): Prisma.InputJsonValue | typeof Prisma.JsonNull {
  if (value === null || value === undefined) {
    return Prisma.JsonNull;
  }
  return toInputJsonValue(value);
}

export function toJsonValue(value: unknown): Prisma.JsonValue {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (Array.isArray(value)) {
    return value.map((entry) => toJsonValue(entry));
  }
  if (isRecord(value)) {
    const out: Prisma.JsonObject = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) {
        out[k] = toJsonValue(v);
      }
    }
    return out;
  }
  return toSafeString(value);
}
