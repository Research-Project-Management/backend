import type { MilestoneStatusValue } from './milestone.policy';
import {
  type MilestoneProgress,
  MilestoneProgressVO,
} from './milestone.progress';

export type { MilestoneProgress };

export interface MilestoneRecord {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  targetDate: Date | null;
  status: MilestoneStatusValue;
  sequence: number;
  createdById: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface MilestoneWithProgress extends MilestoneRecord {
  progress: MilestoneProgress;
}

export interface MilestoneWorkItemSummary {
  id: string;
  identifier: string | null;
  title: string;
  completed: boolean;
  priority: string;
  dueDate: Date | null;
  state: {
    id: string;
    name: string;
    color: string;
    group: string;
  };
}

export interface MilestoneDetail extends MilestoneWithProgress {
  workItems: MilestoneWorkItemSummary[];
}

export interface MilestoneWithCompletionRows extends MilestoneRecord {
  workItems: ReadonlyArray<{ completed: boolean }>;
}

export interface MilestoneWithDetailRows extends MilestoneRecord {
  workItems: MilestoneWorkItemSummary[];
}

/**
 * Data Mapper translating persistence models into Milestone domain DTOs.
 */
export class MilestoneMapper {
  toEmptyProgress<T extends MilestoneRecord>(
    milestone: T,
  ): T & { progress: MilestoneProgress } {
    return {
      ...milestone,
      progress: MilestoneProgressVO.empty().toJSON(),
    };
  }

  toWithCounts<T extends MilestoneRecord>(
    milestone: T,
    totalItems: number,
    completedItems: number,
  ): T & { progress: MilestoneProgress } {
    return {
      ...milestone,
      progress: MilestoneProgressVO.fromCounts(
        totalItems,
        completedItems,
      ).toJSON(),
    };
  }

  toWithProgress<T extends MilestoneRecord>(
    row: T & { workItems: ReadonlyArray<{ completed: boolean }> },
  ): Omit<T, 'workItems'> & { progress: MilestoneProgress } {
    const { workItems, ...milestone } = row;
    return {
      ...milestone,
      progress: MilestoneProgressVO.fromWorkItems(workItems).toJSON(),
    };
  }

  toDetail<T extends MilestoneRecord>(
    row: T & { workItems: MilestoneWorkItemSummary[] },
    counts?: { totalItems: number; completedItems: number },
  ): Omit<T, 'workItems'> & {
    progress: MilestoneProgress;
    workItems: MilestoneWorkItemSummary[];
  } {
    const { workItems, ...milestone } = row;
    const progress = counts
      ? MilestoneProgressVO.fromCounts(
          counts.totalItems,
          counts.completedItems,
        ).toJSON()
      : MilestoneProgressVO.fromWorkItems(workItems).toJSON();
    return {
      ...milestone,
      progress,
      workItems,
    };
  }
}

export const milestoneMapper = new MilestoneMapper();
