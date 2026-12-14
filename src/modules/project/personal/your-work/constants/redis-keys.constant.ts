export const YOUR_WORK_REDIS_KEYS = {
  ttlSeconds: 15,
  summary: (userId: string, projectId?: string) =>
    `flux:personal:your-work:v1:${userId}:${projectId || 'all'}`,
} as const;
