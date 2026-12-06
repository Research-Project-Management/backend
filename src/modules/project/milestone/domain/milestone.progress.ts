export interface MilestoneProgress {
  totalItems: number;
  completedItems: number;
  completionPercentage: number;
}

/**
 * Immutable Value Object representing the completion progress of a Milestone.
 * Single source of truth for progress calculation across list, detail, and update flows.
 */
export class MilestoneProgressVO {
  readonly totalItems: number;
  readonly completedItems: number;
  readonly completionPercentage: number;

  private constructor(totalItems: number, completedItems: number) {
    this.totalItems = totalItems;
    this.completedItems = completedItems;
    this.completionPercentage =
      totalItems > 0 ? Math.round((completedItems / totalItems) * 100) : 0;
  }

  static empty(): MilestoneProgressVO {
    return new MilestoneProgressVO(0, 0);
  }

  static fromCounts(
    totalItems: number,
    completedItems: number,
  ): MilestoneProgressVO {
    const safeTotal = Math.max(0, totalItems);
    const safeCompleted = Math.min(safeTotal, Math.max(0, completedItems));
    return new MilestoneProgressVO(safeTotal, safeCompleted);
  }

  static fromWorkItems(
    items: ReadonlyArray<{ completed: boolean }>,
  ): MilestoneProgressVO {
    const total = items.length;
    const completed = items.filter((item) => item.completed).length;
    return new MilestoneProgressVO(total, completed);
  }

  isComplete(): boolean {
    return this.totalItems > 0 && this.completedItems === this.totalItems;
  }

  toJSON(): MilestoneProgress {
    return {
      totalItems: this.totalItems,
      completedItems: this.completedItems,
      completionPercentage: this.completionPercentage,
    };
  }
}
