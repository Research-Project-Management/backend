export const EXPERIMENTS_REDIS_KEYS = {
  tokenTtlSeconds: 60,
  tokenTouchedTtlSeconds: 300,
  groupsTtlSeconds: 60,
  facetsTtlSeconds: 30,
  epochTtlSeconds: 86_400,
  sweepLockTtlMs: 10_000,

  token: (tokenHash: string) => `flux:exp:token:${tokenHash}`,
  tokenTouched: (tokenId: string) => `flux:exp:token:touched:${tokenId}`,
  groupsEpoch: (spaceId: string) => `flux:exp:epoch:groups:${spaceId}`,
  facetsEpoch: (spaceId: string) => `flux:exp:epoch:facets:${spaceId}`,
  groups: (
    spaceId: string,
    includeDeleted: boolean,
    paperRefId?: string,
    epoch = 0,
  ) =>
    `flux:exp:groups:${spaceId}:v${epoch}:${includeDeleted ? 'all' : 'active'}:${paperRefId || 'any'}`,
  facets: (spaceId: string, experimentId?: string, epoch = 0) =>
    `flux:exp:facets:${spaceId}:v${epoch}:${experimentId || 'all'}`,
  sweepLock: (sweepId: string) => `flux:exp:lock:sweep:${sweepId}`,
} as const;
