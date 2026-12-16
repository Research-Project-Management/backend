import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { Role } from '@/modules/identity/authz/domain/role.enum';

export interface WorkItemPolicySubject {
  readonly userId: string;
  readonly role: Role;
}

export interface WorkItemPolicyResource {
  readonly id: string;
  readonly createdById?: string | null;
  readonly isLocked?: boolean | null;
}

/**
 * Enforces ownership and lock governance on Work Items.
 */
export function assertCanModifyWorkItem(
  subject: WorkItemPolicySubject,
  workItem: WorkItemPolicyResource,
  action: 'update' | 'delete',
): void {
  if (!workItem) {
    throw new NotFoundException('Work item not found');
  }

  if (subject.role === Role.REVIEWER) {
    throw new ForbiddenException({
      statusCode: 403,
      code: 'FORBIDDEN_ROLE_READONLY',
      message: 'Reviewers have read-only access to work items.',
    });
  }

  if (subject.role === Role.OWNER) {
    return;
  }

  if (action === 'delete') {
    if (subject.role === Role.COORDINATOR) {
      return;
    }

    const isCreator =
      workItem.createdById && workItem.createdById === subject.userId;
    if (isCreator) {
      return;
    }

    throw new ForbiddenException({
      statusCode: 403,
      code: 'FORBIDDEN_WORK_ITEM_DELETE',
      message:
        'Access denied: Contributors can only delete work items they created.',
    });
  }

  if (action === 'update') {
    if (workItem.isLocked && subject.role !== Role.COORDINATOR) {
      throw new ForbiddenException({
        statusCode: 403,
        code: 'FORBIDDEN_WORK_ITEM_LOCKED',
        message:
          'This work item is locked. Contact a project coordinator or owner to make changes.',
      });
    }
  }
}
