export const PROJECT_ACCESS_REDIS_KEYS = {
  /** Cache key for full member access context (role + overrides + effective permissions) */
  context: (projectId: string, userId: string) =>
    `flux:proj:access:${projectId}:${userId}`,

  /** Role cache key */
  role: (projectId: string, userId: string) =>
    `flux:proj:access:role:${projectId}:${userId}`,

  /** Permissions cache key */
  permissions: (projectId: string, userId: string) =>
    `flux:proj:access:perms:${projectId}:${userId}`,
};
