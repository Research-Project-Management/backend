/**
 * Your Work Domain Types & Interfaces
 */

import { WorkItem } from '@prisma/client';
import type { StateGroup } from '@/modules/project/work-item';

export interface SpaceWorkloadBreakdown {
  spaceId: string;
  spaceName: string;
  spaceIdentifier: string | null;
  spaceAvatar: string | null;
  assignedCount: number;
  createdCount: number;
  totalCount: number;
  stateGroupBreakdown: Record<StateGroup, number>;
  completionRate: number;
}

export interface UserProfileData {
  id: string;
  name: string | null;
  email: string | null;
  avatar: string | null;
  createdAt: Date | string;
}

export interface UserMinimal {
  id: string;
  name: string | null;
  email: string | null;
  avatar: string | null;
}

export interface ProjectMinimal {
  id: string;
  name: string;
  avatar: string | null;
  identifier: string | null;
  states?: unknown;
}

export interface YourWorkRecentItem {
  id: string;
  type?: string;
  entityType: string;
  entityId: string;
  title: string;
  spaceId?: string | null;
  project?: {
    id: string;
    name?: string | null;
    identifier?: string | null;
  } | null;
  lastInteractedAt: Date;
  updatedAt?: Date;
}

export interface UserWorkItem extends WorkItem {
  completed: boolean;
  authorId: string;
  columnId: string;
  assigneeIds: string[];
  author: UserMinimal;
  assignee: UserMinimal | null;
  project: ProjectMinimal;
}

export interface ActivityFeedActor {
  name?: string | null;
  avatar?: string | null;
}

export interface ActivityFeedProject {
  id: string;
  name: string;
}

export interface ActivityFeedItem {
  id: string;
  entityType: string;
  verb: string;
  field?: string | null;
  oldValue?: string | null;
  newValue?: string | null;
  actorId: string;
  spaceId?: string | null;
  createdAt: Date;
  entityId: string;
  actor?: ActivityFeedActor | null;
  space?: {
    type?: 'personal' | 'project';
    project?: ActivityFeedProject | null;
  } | null;
}

export interface YourWorkActivityItem {
  id: string;
  type: string;
  actorName: string;
  actionVerb: string;
  targetIdentifier: string | null;
  targetTitle: string;
  content: string;
  time: string;
  itemId: string;
  user?: {
    name: string;
    avatar: string | null;
  };
  project?: {
    id: string;
    name: string;
  };
}
