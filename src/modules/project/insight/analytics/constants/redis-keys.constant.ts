export const ANALYTICS_REDIS_KEYS = {
  ttlSeconds: 60,
  summary: (projectId: string) => `flux:analytics:proj:${projectId}:summary:v3`,
  throughput: (projectId: string, range: string, granularity: string) =>
    `flux:analytics:proj:${projectId}:throughput:${range}:${granularity}`,
  breakdown: (projectId: string, scope: string) =>
    `flux:analytics:proj:${projectId}:breakdown:v4:${scope}`,
  projectInsights: (projectId: string) =>
    `flux:analytics:proj:${projectId}:insights`,
  projectOverview: (projectId: string) =>
    `flux:analytics:proj:${projectId}:overview`,
  projectPattern: (projectId: string) => `flux:analytics:proj:${projectId}:*`,
  userOverview: (userId: string) => `flux:analytics:user:${userId}:overview`,
  userPattern: (userId: string) => `flux:analytics:user:${userId}:*`,
} as const;
