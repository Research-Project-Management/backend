/**
 * Your Work Domain Types & Interfaces
 */

import { WorkItem } from '@prisma/client';
import type { StateGroup } from '@/modules/project/work-item';

export interface ProjectWorkloadBreakdown {
  projectId: string;
  projectName: string;
  projectIdentifier: string | null;
  projectAvatar: string | null;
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

export interface UserWorkItem extends WorkItem {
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
  projectId?: string | null;
  createdAt: Date;
  entityId: string;
  actor?: ActivityFeedActor | null;
  project?: ActivityFeedProject | null;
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

export interface PersonalProjectScope extends ProjectMinimal {
  memberRole: string;
  canWrite: boolean;
}

export interface PersonalMilestoneItem {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  targetDate: Date | null;
  status: string;
  sequence: number;
  project: {
    id: string;
    name: string;
    identifier: string | null;
    avatar: string | null;
  };
  totalItems: number;
  completedItems: number;
  progress: number;
}

export interface PersonalWorkItemsResponse {
  workItems: UserWorkItem[];
  projects: PersonalProjectScope[];
}

export interface PersonalMilestonesResponse {
  milestones: PersonalMilestoneItem[];
  projects: PersonalProjectScope[];
}
