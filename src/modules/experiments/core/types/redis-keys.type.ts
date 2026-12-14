export const EXPERIMENTS_REDIS_KEYS = {
  tokenTtlSeconds: 60,
  tokenTouchedTtlSeconds: 300,
  groupsTtlSeconds: 60,
  facetsTtlSeconds: 30,
  sweepLockTtlMs: 10_000,

  token: (tokenHash: string) => `flux:exp:token:${tokenHash}`,
  tokenTouched: (tokenId: string) => `flux:exp:token:touched:${tokenId}`,
  groups: (spaceId: string, includeDeleted: boolean, paperRefId?: string) =>
    `flux:exp:groups:${spaceId}:${includeDeleted ? 'all' : 'active'}:${paperRefId || 'any'}`,
  groupsPattern: (spaceId: string) => `flux:exp:groups:${spaceId}:*`,
  facets: (spaceId: string, experimentId?: string) =>
    `flux:exp:facets:${spaceId}:${experimentId || 'all'}`,
  facetsPattern: (spaceId: string) => `flux:exp:facets:${spaceId}:*`,
  sweepLock: (sweepId: string) => `flux:exp:lock:sweep:${sweepId}`,
} as const;
