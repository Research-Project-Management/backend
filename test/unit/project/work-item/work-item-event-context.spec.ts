import { EventHandler } from '@/modules/project/work-item/core/handlers/event.handler';

describe('Work item event project context', () => {
  it('includes projectId on update events for Overview cache invalidation', () => {
    const emit = jest.fn();
    const handler = new EventHandler({ emit } as never);

    handler.dispatchUpdateEvents(
      {
        id: 'work-item-1',
        spaceId: 'project-1',
        stateId: 'state-1',
        columnId: 'state-1',
        priority: 'none',
        title: 'Read paper',
        content: '',
        assigneeId: null,
      } as never,
      { title: 'Read foundational paper' } as never,
      'user-1',
    );

    const updatedEvent = emit.mock.calls.find(
      ([name]) => name === 'work-item.updated',
    );

    expect(updatedEvent?.[1]).toMatchObject({
      projectId: 'project-1',
      spaceId: 'project-1',
    });
  });
});
