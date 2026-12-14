export const PERSONAL_SPACE_ALIASES: ReadonlySet<string> = new Set([
  'personal',
  'me',
  'user',
  'default',
  'global',
  '',
]);

export function isPersonalSpaceAlias(raw?: unknown): boolean {
  return (
    typeof raw === 'string' &&
    PERSONAL_SPACE_ALIASES.has(raw.trim().toLowerCase())
  );
}
