export const YOUR_WORK_REDIS_KEYS = {
  ttlSeconds: 15,
  summary: (userId: string, spaceId?: string) =>
    `flux:personal:your-work:v2:${userId}:${spaceId || 'all'}`,
} as const;
