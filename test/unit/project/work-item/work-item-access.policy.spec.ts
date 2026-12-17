import { ForbiddenException } from '@nestjs/common';
import { Role } from '@/modules/identity/authz/domain/role.enum';
import { assertCanModifyWorkItem } from '@/modules/project/work-item/core/helpers/work-item-access.policy';

const workItem = {
  id: 'wi-1',
  createdById: 'researcher-1',
};

describe('Work item access policy', () => {
  it('allows owners and coordinators to update and delete work items', () => {
    expect(() =>
      assertCanModifyWorkItem(
        { userId: 'user-1', role: Role.OWNER },
        workItem,
        'update',
      ),
    ).not.toThrow();
    expect(() =>
      assertCanModifyWorkItem(
        { userId: 'user-1', role: Role.COORDINATOR },
        workItem,
        'delete',
      ),
    ).not.toThrow();
  });

  it('keeps reviewers read-only', () => {
    expect(() =>
      assertCanModifyWorkItem(
        { userId: 'reviewer-1', role: Role.REVIEWER },
        workItem,
        'update',
      ),
    ).toThrow(ForbiddenException);
  });

  it('limits contributor deletion to work items they created', () => {
    expect(() =>
      assertCanModifyWorkItem(
        { userId: 'researcher-1', role: Role.CONTRIBUTOR },
        workItem,
        'delete',
      ),
    ).not.toThrow();

    expect(() =>
      assertCanModifyWorkItem(
        { userId: 'researcher-2', role: Role.CONTRIBUTOR },
        workItem,
        'delete',
      ),
    ).toThrow(ForbiddenException);
  });
});
