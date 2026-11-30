/**
 * modules/pages/page/domain/restored-path.policy.ts
 * Pure domain policy computing conflict-free virtual paths when restoring soft-deleted assets.
 */

import { NodePathVo, type ParsedNodePath } from '@/modules/pages/core';

export const MAX_RESTORED_SUFFIX_ATTEMPTS = 50;

export interface RestoredPathCandidate {
  readonly leafName: string;
  readonly normalizedPath: string;
  readonly relativePath: string;
  readonly parsed: ParsedNodePath;
}

export function buildRestoredCandidatePath(
  baseParsed: ParsedNodePath,
  attempt: number,
): RestoredPathCandidate {
  if (attempt <= 0) {
    return {
      leafName: baseParsed.leafName,
      normalizedPath: baseParsed.normalizedPath,
      relativePath: baseParsed.relativePath,
      parsed: baseParsed,
    };
  }

  const suffix = attempt === 1 ? ' (Restored)' : ` (Restored ${attempt})`;
  const finalLeafName = NodePathVo.withSuffixBeforeExt(
    baseParsed.leafName,
    suffix,
  );
  const cleanPath =
    baseParsed.parentPath && baseParsed.parentPath !== '/'
      ? `${baseParsed.parentPath}/${finalLeafName}`
      : `/${finalLeafName}`;
  const reparsed = NodePathVo.parse(cleanPath, finalLeafName);

  return {
    leafName: finalLeafName,
    normalizedPath: cleanPath,
    relativePath: reparsed.relativePath,
    parsed: reparsed,
  };
}

export function isSameBackingAssetConflict(
  conflict: { docId?: string | null; fileId?: string | null } | null | undefined,
  type: 'DOC' | 'FILE',
  assetId: string,
): boolean {
  if (!conflict) return true;
  const conflictAssetId = type === 'DOC' ? conflict.docId : conflict.fileId;
  return conflictAssetId === assetId;
}
