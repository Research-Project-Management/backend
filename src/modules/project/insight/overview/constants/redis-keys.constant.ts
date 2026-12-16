export const OVERVIEW_REDIS_KEYS = {
  ttlSeconds: 20,
  project: (projectId: string) => `flux:insight:overview:v2:${projectId}`,
} as const;
