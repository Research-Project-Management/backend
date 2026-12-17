import { EntityType, Prisma } from '@prisma/client';

export type WorkItemVerb =
  | 'created'
  | 'updated'
  | 'status_changed'
  | 'assigned'
  | 'unassigned'
  | 'deleted'
  | 'transitioned'
  | 'approval_submitted'
  | 'approval_approved'
  | 'approval_changes_requested'
  | 'approval_rejected'
  | 'archived'
  | 'restored';

export type PaperVerb =
  'created' | 'updated' | 'deleted' | 'imported' | 'analyzed';

export type PageVerb = 'created' | 'updated' | 'deleted' | 'published';

export interface BaseActivityEvent {
  entityId: string;
  actorId: string;
  spaceId?: string | null;
  projectId?: string | null;
  timestamp?: Date;
}

export interface WorkItemActivityEvent extends BaseActivityEvent {
  entityType: 'work_item' | 'item';
  verb: WorkItemVerb;
  field?:
    | 'columnId'
    | 'priority'
    | 'assigneeId'
    | 'title'
    | 'description'
    | 'state'
    | (string & {});
  oldValue?: string;
  newValue?: string;
  oldIdentifier?: string;
  newIdentifier?: string;
}

export interface PaperActivityEvent extends BaseActivityEvent {
  entityType: 'paper';
  verb: PaperVerb;
  field?: 'title' | 'ragStatus' | 'collectionId';
  oldValue?: string;
  newValue?: string;
}

export interface PageActivityEvent extends BaseActivityEvent {
  entityType: 'page';
  verb: PageVerb;
  field?: 'title' | 'content';
  oldValue?: string;
  newValue?: string;
}

export interface GenericActivityEvent extends BaseActivityEvent {
  entityType: EntityType;
  verb: string;
  field?: string;
  oldValue?: string;
  newValue?: string;
  oldIdentifier?: string;
  newIdentifier?: string;
}

export type DomainActivityEvent =
  | WorkItemActivityEvent
  | PaperActivityEvent
  | PageActivityEvent
  | GenericActivityEvent;

export const ACTOR_MINIMAL_SELECT = {
  id: true,
  email: true,
  profile: {
    select: {
      name: true,
      avatar: true,
    },
  },
} as const;

export type ActivityActor = {
  id: string;
  email: string | null;
  name?: string;
  avatar?: string | null;
  profile?: {
    name: string;
    avatar: string | null;
  } | null;
};

export type ActivityEventWithActor = Omit<
  Prisma.ActivityEventGetPayload<{
    include: {
      actor: { select: typeof ACTOR_MINIMAL_SELECT };
      space: {
        select: {
          id: true;
          project: { select: { id: true; name: true } };
        };
      };
    };
  }>,
  'actor'
> & {
  actor: ActivityActor | null;
};

export type WorkItemWithProject = {
  id: string;
  title: string;
  spaceId: string;
  stateId: string;
  columnId: string;
  completed: boolean;
  createdAt: Date;
  updatedAt: Date;
  project: {
    id: string;
    name: string;
    states: unknown;
  } | null;
};

export type WorkItemCommentWithAuthor = {
  id: string;
  content: string;
  workItemId: string;
  createdAt: Date;
  updatedAt: Date;
  createdById: string;
  authorId: string;
  author: ActivityActor | null;
  [key: string]: unknown;
};
