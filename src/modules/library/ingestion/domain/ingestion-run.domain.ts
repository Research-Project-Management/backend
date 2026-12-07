import { InvalidStateTransitionException } from '@/modules/library/core/errors/domain.exception';
import type { IngestionStageName } from '@/modules/library/ingestion/types/ingestion.types';
export type { IngestionStageName };

type IngestionDomainStatus =
  | 'PENDING'
  | 'RUNNING'
  | 'COMPLETED'
  | 'FAILED_RETRYABLE'
  | 'FAILED_FINAL'
  | 'CANCELLED'
  | 'STALLED'
  | 'COMPENSATING';

function isIngestionDomainStatus(val: string): val is IngestionDomainStatus {
  return (
    val === 'PENDING' ||
    val === 'RUNNING' ||
    val === 'COMPLETED' ||
    val === 'FAILED_RETRYABLE' ||
    val === 'FAILED_FINAL' ||
    val === 'CANCELLED' ||
    val === 'STALLED' ||
    val === 'COMPENSATING'
  );
}

/**
 * IngestionStatus Value Object enforcing valid pipeline lifecycle transitions.
 */
export class IngestionStatusVo {
  private readonly statusValue: IngestionDomainStatus;

  private constructor(value: IngestionDomainStatus) {
    this.statusValue = value;
  }

  public static create(rawStatus?: string | null): IngestionStatusVo {
    if (!rawStatus) return new IngestionStatusVo('PENDING');
    const upper = rawStatus.trim().toUpperCase();
    if (!isIngestionDomainStatus(upper)) {
      throw new InvalidStateTransitionException(
        `Invalid Ingestion status: "${rawStatus}"`,
        { rawStatus: rawStatus ?? 'UNKNOWN' },
      );
    }
    return new IngestionStatusVo(upper);
  }

  public get value(): IngestionDomainStatus {
    return this.statusValue;
  }

  public get isCompensating(): boolean {
    return this.statusValue === 'COMPENSATING';
  }

  public get isTerminal(): boolean {
    return (
      this.statusValue === 'COMPLETED' ||
      this.statusValue === 'FAILED_FINAL' ||
      this.statusValue === 'CANCELLED'
    );
  }

  public canTransitionTo(next: IngestionStatusVo): boolean {
    if (this.isTerminal) {
      return false;
    }

    if (this.statusValue === 'PENDING') {
      return next.value === 'RUNNING' || next.value === 'CANCELLED';
    }

    if (this.statusValue === 'RUNNING') {
      return (
        next.value === 'COMPLETED' ||
        next.value === 'FAILED_RETRYABLE' ||
        next.value === 'FAILED_FINAL' ||
        next.value === 'CANCELLED' ||
        next.value === 'STALLED' ||
        next.value === 'COMPENSATING'
      );
    }

    if (this.statusValue === 'FAILED_RETRYABLE') {
      return (
        next.value === 'PENDING' ||
        next.value === 'RUNNING' ||
        next.value === 'CANCELLED' ||
        next.value === 'FAILED_FINAL'
      );
    }

    if (this.statusValue === 'STALLED') {
      return (
        next.value === 'PENDING' ||
        next.value === 'RUNNING' ||
        next.value === 'FAILED_FINAL'
      );
    }

    if (this.statusValue === 'COMPENSATING') {
      return (
        next.value === 'FAILED_FINAL' ||
        next.value === 'FAILED_RETRYABLE' ||
        next.value === 'CANCELLED'
      );
    }

    return false;
  }

  public equals(other?: IngestionStatusVo | null): boolean {
    if (!other) return false;
    return this.statusValue === other.statusValue;
  }

  public toString(): string {
    return this.statusValue;
  }
}

interface CreateIngestionRunProps {
  id?: string;
  userId: string;
  projectId?: string | null;
  sourceType: string;
  totalItems?: number;
}

interface ReconstituteIngestionRunProps {
  id: string;
  userId: string;
  projectId?: string | null;
  sourceType: string;
  status: string;
  totalItems: number;
  processedItems: number;
  failedItems: number;
  errorReason?: string | null;
  startedAt: Date;
  completedAt?: Date | null;
  completedSteps?: IngestionStageName[];
  currentStep?: IngestionStageName | null;
  compensatedSteps?: IngestionStageName[];
  compensationReason?: string | null;
}

interface IngestionRunState {
  readonly id: string;
  readonly userId: string;
  readonly projectId?: string | null;
  readonly sourceType: string;
  status: IngestionStatusVo;
  totalItems: number;
  processedItems: number;
  failedItems: number;
  errorReason?: string | null;
  readonly startedAt: Date;
  completedAt?: Date | null;
  currentStep?: IngestionStageName | null;
  completedSteps: IngestionStageName[];
  compensatedSteps: IngestionStageName[];
  compensationReason?: string | null;
}

/**
 * IngestionRun Aggregate Root.
 */
export class IngestionRunAggregate {
  private readonly state: IngestionRunState;

  private constructor(props: {
    id: string;
    userId: string;
    projectId?: string | null;
    sourceType: string;
    status: IngestionStatusVo;
    totalItems: number;
    processedItems: number;
    failedItems: number;
    errorReason?: string | null;
    startedAt: Date;
    completedAt?: Date | null;
    completedSteps?: IngestionStageName[];
    currentStep?: IngestionStageName | null;
    compensatedSteps?: IngestionStageName[];
    compensationReason?: string | null;
  }) {
    this.state = {
      id: props.id,
      userId: props.userId,
      projectId: props.projectId,
      sourceType: props.sourceType,
      status: props.status,
      totalItems: props.totalItems,
      processedItems: props.processedItems,
      failedItems: props.failedItems,
      errorReason: props.errorReason,
      startedAt: props.startedAt,
      completedAt: props.completedAt,
      completedSteps: props.completedSteps ? [...props.completedSteps] : [],
      currentStep: props.currentStep ?? null,
      compensatedSteps: props.compensatedSteps
        ? [...props.compensatedSteps]
        : [],
      compensationReason: props.compensationReason ?? null,
    };
  }

  public static create(props: CreateIngestionRunProps): IngestionRunAggregate {
    const id = props.id || crypto.randomUUID();
    return new IngestionRunAggregate({
      id,
      userId: props.userId,
      projectId: props.projectId,
      sourceType: props.sourceType,
      status: IngestionStatusVo.create('RUNNING'),
      totalItems: props.totalItems || 1,
      processedItems: 0,
      failedItems: 0,
      startedAt: new Date(),
    });
  }

  public static reconstitute(
    props: ReconstituteIngestionRunProps,
  ): IngestionRunAggregate {
    return new IngestionRunAggregate({
      id: props.id,
      userId: props.userId,
      projectId: props.projectId,
      sourceType: props.sourceType,
      status: IngestionStatusVo.create(props.status),
      totalItems: props.totalItems,
      processedItems: props.processedItems,
      failedItems: props.failedItems,
      errorReason: props.errorReason,
      startedAt: props.startedAt,
      completedAt: props.completedAt,
      completedSteps: props.completedSteps,
      currentStep: props.currentStep,
      compensatedSteps: props.compensatedSteps,
      compensationReason: props.compensationReason,
    });
  }

  public get id(): string {
    return this.state.id;
  }
  public get userId(): string {
    return this.state.userId;
  }
  public get projectId(): string | null | undefined {
    return this.state.projectId;
  }
  public get sourceType(): string {
    return this.state.sourceType;
  }
  public get status(): string {
    return this.state.status.value;
  }
  public get totalItems(): number {
    return this.state.totalItems;
  }
  public get processedItems(): number {
    return this.state.processedItems;
  }
  public get failedItems(): number {
    return this.state.failedItems;
  }
  public get errorReason(): string | null | undefined {
    return this.state.errorReason;
  }
  public get startedAt(): Date {
    return this.state.startedAt;
  }
  public get completedAt(): Date | null | undefined {
    return this.state.completedAt;
  }
  public get currentStep(): IngestionStageName | null | undefined {
    return this.state.currentStep;
  }
  public get completedSteps(): IngestionStageName[] {
    return [...this.state.completedSteps];
  }
  public get compensatedSteps(): IngestionStageName[] {
    return [...this.state.compensatedSteps];
  }
  public get compensationReason(): string | null | undefined {
    return this.state.compensationReason;
  }

  public startStep(stageName: IngestionStageName): void {
    if (this.state.status.value !== 'RUNNING') {
      throw new InvalidStateTransitionException(
        `Cannot start step "${stageName}" on run in status ${this.state.status.value}`,
        { currentStatus: this.state.status.value, targetStage: stageName },
      );
    }
    this.state.currentStep = stageName;
  }

  public completeStep(
    stageName: IngestionStageName,
    _durationMs: number = 0,
  ): void {
    if (!this.state.completedSteps.includes(stageName)) {
      this.state.completedSteps.push(stageName);
    }
    this.state.currentStep = null;
  }

  public failStep(_stageName: IngestionStageName, errorReason: string): void {
    this.state.currentStep = null;
    this.state.errorReason = errorReason;
  }

  public startCompensation(
    _failedStage: IngestionStageName,
    reason: string,
  ): void {
    this.state.status = IngestionStatusVo.create('COMPENSATING');
    this.state.compensationReason = reason;
    this.state.errorReason = reason;
  }

  public recordCompensatedStep(stageName: IngestionStageName): void {
    if (!this.state.compensatedSteps.includes(stageName)) {
      this.state.compensatedSteps.push(stageName);
    }
  }

  public completeCompensation(isRetryable = false): void {
    this.state.status = IngestionStatusVo.create(
      isRetryable ? 'FAILED_RETRYABLE' : 'FAILED_FINAL',
    );
    if (!this.state.errorReason) {
      this.state.errorReason = this.state.compensationReason;
    }
    if (this.state.compensatedSteps.length === 0) {
      this.state.compensatedSteps = [...this.state.completedSteps].reverse();
    }
    if (!isRetryable) {
      this.state.completedAt = new Date();
    }
  }

  public recordProgress(processedDelta: number, failedDelta: number = 0): void {
    this.state.processedItems += processedDelta;
    this.state.failedItems += failedDelta;
  }

  public complete(processedItems = 1): void {
    const nextStatus = IngestionStatusVo.create('COMPLETED');
    if (!this.state.status.canTransitionTo(nextStatus)) {
      throw new InvalidStateTransitionException(
        `Cannot transition from status "${this.state.status.value}" to "COMPLETED" for run ${this.state.id}`,
        {
          currentStatus: this.state.status.value,
          targetStatus: 'COMPLETED',
          runId: this.state.id,
        },
      );
    }

    this.state.status = nextStatus;
    this.state.processedItems = processedItems;
    this.state.completedAt = new Date();
  }

  public fail(reason: string, failedItems = 1, isRetryable = false): void {
    const nextStatusStr = isRetryable ? 'FAILED_RETRYABLE' : 'FAILED_FINAL';
    const nextStatus = IngestionStatusVo.create(nextStatusStr);

    if (!this.state.status.canTransitionTo(nextStatus)) {
      throw new InvalidStateTransitionException(
        `Cannot transition from status "${this.state.status.value}" to "${nextStatusStr}" for run ${this.state.id}`,
        {
          currentStatus: this.state.status.value,
          targetStatus: nextStatusStr,
          runId: this.state.id,
        },
      );
    }

    this.state.status = nextStatus;
    this.state.failedItems = failedItems;
    this.state.errorReason = reason;
    this.state.completedAt = new Date();
  }
}
