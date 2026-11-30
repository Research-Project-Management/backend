import {
  MILESTONE_STATUS,
  MilestoneDomainError,
  type MilestoneStatusValue,
  milestoneStatusPolicy,
} from './milestone.policy';

export interface MilestoneCreateData<
  TStatus extends MilestoneStatusValue = MilestoneStatusValue,
> {
  projectId: string;
  name: string;
  description?: string;
  targetDate?: Date | null;
  status?: TStatus;
  sequence?: number;
  createdById?: string;
}

export interface MilestoneUpdateData<
  TStatus extends MilestoneStatusValue = MilestoneStatusValue,
> {
  name?: string;
  description?: string;
  targetDate?: Date | null;
  status?: TStatus;
  sequence?: number;
}

export interface MilestoneCreateInput<
  TStatus extends MilestoneStatusValue = MilestoneStatusValue,
> {
  projectId: string;
  name: string;
  description?: string;
  targetDate?: string | null;
  status?: TStatus;
  sequence: number;
  createdById?: string;
}

export interface MilestoneUpdateInput<
  TStatus extends MilestoneStatusValue = MilestoneStatusValue,
> {
  currentStatus: TStatus;
  name?: string;
  description?: string;
  targetDate?: string | null;
  status?: TStatus;
  sequence?: number;
}

/**
 * Domain entity encapsulating Milestone invariants, normalization, and lifecycle rules.
 */
export class MilestoneDomain<
  TStatus extends MilestoneStatusValue = MilestoneStatusValue,
> {
  private readonly projectId: string;
  private readonly name: string;
  private readonly description: string;
  private readonly targetDate: Date | null;
  private readonly status: TStatus;
  private readonly sequence: number;
  private readonly createdById?: string;

  private constructor(params: {
    projectId: string;
    name: string;
    description: string;
    targetDate: Date | null;
    status: TStatus;
    sequence: number;
    createdById?: string;
  }) {
    this.projectId = params.projectId;
    this.name = params.name;
    this.description = params.description;
    this.targetDate = params.targetDate;
    this.status = params.status;
    this.sequence = params.sequence;
    this.createdById = params.createdById;
  }

  static create<TStatus extends MilestoneStatusValue = MilestoneStatusValue>(
    input: MilestoneCreateInput<TStatus>,
  ): MilestoneDomain<TStatus> {
    const cleanName = MilestoneDomain.normalizeName(input.name);
    const parsedDate = MilestoneDomain.parseTargetDate(input.targetDate);

    return new MilestoneDomain({
      projectId: input.projectId,
      name: cleanName,
      description: input.description?.trim() ?? '',
      targetDate: parsedDate,
      status: (input.status ?? MILESTONE_STATUS.active) as TStatus,
      sequence: Math.max(0, input.sequence),
      createdById: input.createdById,
    });
  }

  static buildUpdate<
    TStatus extends MilestoneStatusValue = MilestoneStatusValue,
  >(input: MilestoneUpdateInput<TStatus>): MilestoneUpdateData<TStatus> {
    if (input.status !== undefined) {
      milestoneStatusPolicy.assertTransition(input.currentStatus, input.status);
    }

    return {
      ...(input.name !== undefined && {
        name: MilestoneDomain.normalizeName(input.name),
      }),
      ...(input.description !== undefined && {
        description: input.description.trim(),
      }),
      ...(input.targetDate !== undefined && {
        targetDate: MilestoneDomain.parseTargetDate(input.targetDate),
      }),
      ...(input.status !== undefined && { status: input.status }),
      ...(input.sequence !== undefined && {
        sequence: Math.max(0, input.sequence),
      }),
    };
  }

  private static normalizeName(raw: string): string {
    const clean = raw.trim();
    if (!clean) {
      throw new MilestoneDomainError('Milestone name cannot be empty');
    }
    return clean;
  }

  private static parseTargetDate(raw?: string | null): Date | null {
    if (!raw) return null;
    const date = new Date(raw);
    if (Number.isNaN(date.getTime())) {
      throw new MilestoneDomainError('Invalid milestone targetDate');
    }
    return date;
  }

  toCreateData(): MilestoneCreateData<TStatus> {
    return {
      projectId: this.projectId,
      name: this.name,
      description: this.description,
      targetDate: this.targetDate,
      status: this.status,
      sequence: this.sequence,
      createdById: this.createdById,
    };
  }
}
