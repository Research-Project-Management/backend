import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, WorkItemApprovalStatus } from '@prisma/client';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { DomainActivityEvent } from '@/modules/project/insight/activity/events/activity.events';
import { ApprovalRepository } from './approval.repository';
import type {
  CreateTransitionApprovalRuleDto,
  UpdateTransitionApprovalRuleDto,
  DecideApprovalRequestDto,
} from './dto/approval.dto';

@Injectable()
export class ApprovalService {
  constructor(
    private readonly repository: ApprovalRepository,
    private readonly eventEmitter: EventEmitter2,
  ) {}

  async listRules(spaceId: string) {
    return { rules: await this.repository.findRules(spaceId) };
  }

  async createRule(
    spaceId: string,
    userId: string,
    input: CreateTransitionApprovalRuleDto,
  ) {
    if (input.fromStateId === input.toStateId) {
      throw new BadRequestException(
        'Approval rule must target a different state',
      );
    }
    const [fromState, toState] = await Promise.all([
      this.repository.findState(spaceId, input.fromStateId),
      this.repository.findState(spaceId, input.toStateId),
    ]);
    if (!fromState || !toState) {
      throw new BadRequestException('Both states must belong to this project');
    }
    try {
      const rule = await this.repository.createRule(spaceId, userId, input);
      await this.repository.enableReviewModule(spaceId);
      return rule;
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException(
          'An approval rule already exists for this transition',
        );
      }
      throw error;
    }
  }

  async updateRule(
    spaceId: string,
    id: string,
    input: UpdateTransitionApprovalRuleDto,
  ) {
    const existing = (await this.repository.findRules(spaceId)).find(
      (rule) => rule.id === id,
    );
    if (!existing) throw new NotFoundException('Approval rule not found');
    return this.repository.updateRule(id, input);
  }

  async deleteRule(spaceId: string, id: string) {
    const existing = (await this.repository.findRules(spaceId)).find(
      (rule) => rule.id === id,
    );
    if (!existing) throw new NotFoundException('Approval rule not found');
    await this.repository.deleteRule(id);
    return { message: 'Approval rule deleted successfully' };
  }

  async listRequests(
    spaceId: string,
    userId: string,
    status: WorkItemApprovalStatus | 'decided' = WorkItemApprovalStatus.pending,
  ) {
    const role = await this.repository.findSpaceMemberRole(spaceId, userId);
    if (!role) return { requests: [] };
    const requests = await this.repository.findRequests(spaceId, status);
    return {
      requests: requests.filter(
        (request) =>
          !request.rule.approverRole || request.rule.approverRole === role.role,
      ),
    };
  }

  async decideRequest(
    spaceId: string,
    requestId: string,
    userId: string,
    input: DecideApprovalRequestDto,
  ) {
    const request = await this.repository.findRequest(spaceId, requestId);
    if (!request) throw new NotFoundException('Approval request not found');
    if (request.status !== 'pending') {
      throw new ConflictException('Approval request has already been decided');
    }
    const role = await this.repository.findSpaceMemberRole(spaceId, userId);
    if (
      !role ||
      (request.rule.approverRole && role.role !== request.rule.approverRole)
    ) {
      throw new ForbiddenException(
        'You are not an approver for this transition',
      );
    }
    if (
      input.status === 'approved' &&
      request.workItem.stateId !== request.fromStateId
    ) {
      throw new ConflictException(
        'Work Item is no longer in the requested source state',
      );
    }
    const result = await this.repository.decideRequest(
      requestId,
      input.status,
      userId,
      input.decisionNote,
    );
    if (!result) throw new NotFoundException('Approval request not found');
    this.eventEmitter.emit(
      'activity.event',
      new DomainActivityEvent({
        entityType: 'work_item',
        entityId: result.workItem.id,
        actorId: userId,
        spaceId,
        projectId: spaceId,
        verb: `approval_${input.status}`,
        field: 'approval',
        oldValue: result.fromState.name,
        newValue: input.decisionNote
          ? `${result.toState.name}: ${input.decisionNote}`
          : result.toState.name,
      }),
    );
    return { request: result };
  }
}
