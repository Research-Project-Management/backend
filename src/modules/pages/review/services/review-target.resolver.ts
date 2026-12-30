import { isUuid } from '@/core';
import { getRecordSpaceId, resolveActiveProjectId } from '@/modules/pages/core';
import { ScopeRepository } from '@/modules/pages/docstore';

export interface ResolvedReviewTarget {
  docId?: string;
  spaceId?: string;
  pageId?: string;
  crossSpaceMismatch?: boolean;
}

export async function resolveReviewTarget(params: {
  scopeRepo: ScopeRepository;
  targetId: string;
  authSpace?: string | { id: string } | null;
  routeSpaceId?: string;
}): Promise<ResolvedReviewTarget> {
  const { scopeRepo, targetId, authSpace, routeSpaceId } = params;
  const activeSpaceId =
    resolveActiveProjectId(authSpace) || routeSpaceId?.trim() || undefined;

  if (!isUuid(targetId)) {
    return { spaceId: activeSpaceId };
  }

  if (activeSpaceId) {
    const doc = await scopeRepo.findDocInProject(activeSpaceId, targetId);
    if (doc) {
      return {
        docId: doc.id,
        spaceId: getRecordSpaceId(doc) || activeSpaceId,
        pageId: doc.pageId ?? undefined,
      };
    }
  }

  return { spaceId: activeSpaceId, crossSpaceMismatch: true };
}
