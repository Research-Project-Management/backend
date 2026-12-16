import { Prisma } from '@prisma/client';

const LEGACY_PROJECT_SETTING_KEYS = new Set([
  'identifier',
  'cover',
  'isPrivate',
  'leadId',
  'researchField',
]);

export function cleanProjectSettings(
  settings: Record<string, unknown>,
): Prisma.InputJsonObject {
  const cleaned: Record<string, Prisma.InputJsonValue> = {};
  for (const [key, value] of Object.entries(settings)) {
    if (!LEGACY_PROJECT_SETTING_KEYS.has(key)) {
      cleaned[key] = value as Prisma.InputJsonValue;
    }
  }
  return cleaned as Prisma.InputJsonObject;
}
