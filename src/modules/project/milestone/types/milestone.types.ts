import type { MilestoneStatus } from '@prisma/client';
import type {
  MilestoneDetail,
  MilestoneProgress,
  MilestoneWithProgress,
  MilestoneWorkItemSummary,
} from '../domain/milestone.mapper';

export type {
  MilestoneDetail,
  MilestoneProgress,
  MilestoneWithProgress,
  MilestoneWorkItemSummary,
};

export interface CreateMilestoneData {
  projectId: string;
  name: string;
  description?: string;
  targetDate?: Date | null;
  status?: MilestoneStatus;
  sequence?: number;
  createdById?: string;
}

export interface UpdateMilestoneData {
  name?: string;
  description?: string;
  targetDate?: Date | null;
  status?: MilestoneStatus;
  sequence?: number;
}
