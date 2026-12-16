import { ReviewBadRequestError, ReviewForbiddenError } from './review.errors';
import type { ReviewRoundInfo } from '@/modules/pages/docstore';
import { Role, RoleHierarchy } from '@/modules/identity/authz/domain/role.enum';

export const REVIEW_STATUSES = [
  'draft',
  'in_review',
  'changes_requested',
  'approved',
  'submitted',
  'locked',
] as const;

export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

const REVIEW_TRANSITIONS: Record<ReviewStatus, readonly ReviewStatus[]> = {
  draft: ['in_review'],
  in_review: ['changes_requested', 'approved', 'draft'],
  changes_requested: ['in_review', 'draft'],
  approved: ['submitted', 'in_review', 'draft'],
  submitted: ['locked', 'in_review', 'draft'],
  locked: ['draft'],
};

const PRIVILEGED_TARGET_STATUSES = new Set<ReviewStatus>([
  'draft',
  'submitted',
  'locked',
]);

function hasMinRole(role: string, minRole: Role): boolean {
  return (RoleHierarchy[role as Role] ?? 0) >= RoleHierarchy[minRole];
}

export function assertReviewTransitionAllowed(candidate: {
  role: string;
  fromStatus: ReviewRoundInfo['status'];
  toStatus: ReviewStatus;
}): void {
  const normalizedRole = (candidate.role || '').trim().toLowerCase();
  const { fromStatus, toStatus } = candidate;

  if (
    PRIVILEGED_TARGET_STATUSES.has(toStatus) &&
    !hasMinRole(normalizedRole, Role.COORDINATOR)
  ) {
    throw new ReviewForbiddenError(
      'Only project owner or coordinator can set status to draft, submitted, or locked',
    );
  }

  if (
    toStatus === 'in_review' &&
    !hasMinRole(normalizedRole, Role.CONTRIBUTOR)
  ) {
    throw new ReviewForbiddenError(
      'Only project contributors or owners can request review',
    );
  }

  if (
    fromStatus === 'locked' &&
    !hasMinRole(normalizedRole, Role.COORDINATOR)
  ) {
    throw new ReviewForbiddenError(
      'Document review is locked; only owner or coordinator can change it',
    );
  }

  if (
    fromStatus !== toStatus &&
    !(REVIEW_TRANSITIONS[fromStatus]?.includes(toStatus) ?? false)
  ) {
    throw new ReviewBadRequestError(
      `Invalid review transition: ${fromStatus} -> ${toStatus}`,
    );
  }
}

export function validateCommentLines(
  line?: number,
  lineEnd?: number,
): { startLine: number; endLine: number } {
  const startLine = line ?? 1;
  const endLine = lineEnd ?? startLine;
  if (startLine < 1 || endLine < startLine) {
    throw new ReviewBadRequestError(
      'Invalid comment range: startLine must be >= 1 and endLine >= startLine',
    );
  }
  return { startLine, endLine };
}

export function validateSuggestionRange(body: {
  fromLine?: number;
  toLine?: number;
  fromColumn?: number;
  toColumn?: number;
}): {
  startLine: number;
  endLine: number;
  startCol: number;
  endCol: number;
} {
  const fromLine = body.fromLine ?? 1;
  const toLine = body.toLine ?? fromLine;
  const startCol = body.fromColumn ?? 0;
  const endCol = body.toColumn ?? 0;
  if (fromLine < 1 || toLine < fromLine || startCol < 0 || endCol < 0) {
    throw new ReviewBadRequestError(
      'Invalid suggestion range: startLine >= 1, endLine >= startLine, and columns >= 0 are required',
    );
  }
  return {
    startLine: fromLine - 1,
    endLine: toLine - 1,
    startCol,
    endCol,
  };
}

export function assertCanModifyItem(
  authorId: string | null | undefined,
  userId: string | null | undefined,
  role: Role | undefined,
  message: string,
): void {
  const isAuthor = authorId === userId;
  const isPrivileged = role === Role.COORDINATOR || role === Role.OWNER;
  if (!isAuthor && !isPrivileged) {
    throw new ReviewForbiddenError(message, 'ROLE_INSUFFICIENT');
  }
}
