import {
  InvalidWorkItemLifecycleTransitionError,
  assertWorkItemLifecycleTransition,
  isWorkItemCompletedGroup,
} from '@/modules/project/work-item/state/domain/work-item-lifecycle.policy';

describe('Work item lifecycle policy', () => {
  it('allows normal execution and reopening transitions', () => {
    expect(() =>
      assertWorkItemLifecycleTransition('backlog', 'started'),
    ).not.toThrow();
    expect(() =>
      assertWorkItemLifecycleTransition('started', 'completed'),
    ).not.toThrow();
    expect(() =>
      assertWorkItemLifecycleTransition('completed', 'unstarted'),
    ).not.toThrow();
    expect(() =>
      assertWorkItemLifecycleTransition('cancelled', 'backlog'),
    ).not.toThrow();
  });

  it('rejects reopening a cancelled item directly as completed', () => {
    expect(() =>
      assertWorkItemLifecycleTransition('cancelled', 'completed'),
    ).toThrow(InvalidWorkItemLifecycleTransitionError);
  });

  it('uses the completed state group as the lifecycle completion signal', () => {
    expect(isWorkItemCompletedGroup('completed')).toBe(true);
    expect(isWorkItemCompletedGroup('cancelled')).toBe(false);
    expect(isWorkItemCompletedGroup('started')).toBe(false);
  });
});
