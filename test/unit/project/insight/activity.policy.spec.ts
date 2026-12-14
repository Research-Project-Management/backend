import {
  dedupeRecentEvents,
  normalizeActivityAction,
  shouldRecordActivity,
} from '@/modules/project/insight/activity/domain/activity.policy';

describe('Activity Policy (Pure O(1) / O(E) Specifications)', () => {
  it('filters out view/read noise, missing actor/entity, and no-op field edits', () => {
    expect(
      shouldRecordActivity({ verb: 'viewed', actorId: 'u1', entityId: 'e1' }),
    ).toBe(false);
    expect(
      shouldRecordActivity({
        verb: 'updated',
        field: 'priority',
        oldValue: 'high',
        newValue: 'high',
        actorId: 'u1',
        entityId: 'e1',
      }),
    ).toBe(false);
    expect(
      shouldRecordActivity({ verb: 'created', actorId: '', entityId: 'e1' }),
    ).toBe(false);
    expect(
      shouldRecordActivity({
        verb: 'updated',
        field: 'priority',
        oldValue: 'low',
        newValue: 'high',
        actorId: 'u1',
        entityId: 'e1',
      }),
    ).toBe(true);
  });

  it('normalizes legacy verbs into the canonical ActivityAction union', () => {
    expect(normalizeActivityAction('transitioned')).toBe('moved');
    expect(normalizeActivityAction('unarchived')).toBe('restored');
    expect(normalizeActivityAction('created')).toBe('created');
    expect(normalizeActivityAction('unknown_verb')).toBe('updated');
  });

  it('deduplicates 10,000 events with early exit in linear time (< 15ms)', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const events = Array.from({ length: 10_000 }, (_, i) => ({
      entityType: 'work_item',
      entityId: `w-${i % 15}`,
      createdAt: now,
    }));

    const t0 = performance.now();
    const deduped = dedupeRecentEvents(events, 10);
    const elapsedMs = performance.now() - t0;

    expect(deduped).toHaveLength(10);
    expect(elapsedMs).toBeLessThan(15);
  });
});
