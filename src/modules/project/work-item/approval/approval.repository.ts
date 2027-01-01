import { Injectable } from '@nestjs/common';
import { PrismaService } from '@/core';
import type { WorkItemApprovalStatus } from '@prisma/client';
import type { DecideApprovalRequestDto } from './dto/approval.dto';
import type {
  CreateTransitionApprovalRuleDto,
  UpdateTransitionApprovalRuleDto,
} from './dto/approval.dto';

@Injectable()
export class ApprovalRepository {
  constructor(private readonly prisma: PrismaService) {}

  private async resolveProjectId(spaceId: string): Promise<string | null> {
    const space = await this.prisma.space.findUnique({
      where: { id: spaceId },
      select: { projectId: true },
    });
    return space?.projectId ?? null;
  }

  findRules(spaceId: string) {
    return this.prisma.transitionApprovalRule.findMany({
      where: { spaceId },
      include: {
        fromState: {
          select: { id: true, name: true, group: true, color: true },
        },
        toState: { select: { id: true, name: true, group: true, color: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
  }

  findRule(spaceId: string, fromStateId: string, toStateId: string) {
    return this.prisma.transitionApprovalRule.findUnique({
      where: {
        spaceId_fromStateId_toStateId: { spaceId, fromStateId, toStateId },
      },
    });
  }

  createRule(
    spaceId: string,
    createdById: string,
    input: CreateTransitionApprovalRuleDto,
  ) {
    return this.prisma.transitionApprovalRule.create({
      data: {
        spaceId,
        createdById,
        fromStateId: input.fromStateId,
        toStateId: input.toStateId,
        approverRole: input.approverRole ?? 'reviewer',
        enabled: input.enabled ?? true,
      },
      include: {
        fromState: {
          select: { id: true, name: true, group: true, color: true },
        },
        toState: { select: { id: true, name: true, group: true, color: true } },
      },
    });
  }

  updateRule(id: string, input: UpdateTransitionApprovalRuleDto) {
    return this.prisma.transitionApprovalRule.update({
      where: { id },
      data: input,
      include: {
        fromState: {
          select: { id: true, name: true, group: true, color: true },
        },
        toState: { select: { id: true, name: true, group: true, color: true } },
      },
    });
  }

  deleteRule(id: string) {
    return this.prisma.transitionApprovalRule.delete({ where: { id } });
  }

  findState(spaceId: string, stateId: string) {
    return this.prisma.workItemState.findFirst({
      where: { id: stateId, spaceId },
    });
  }

  findSpaceMemberRole(spaceId: string, userId: string) {
    return this.resolveProjectId(spaceId).then((projectId) =>
      projectId
        ? this.prisma.projectMember.findFirst({
            where: { projectId, userId },
            select: { role: true },
          })
        : null,
    );
  }

  async findRequests(
    spaceId: string,
    status: WorkItemApprovalStatus | 'decided',
  ) {
    const requests = await this.prisma.workItemApprovalRequest.findMany({
      where: {
        workItem: { spaceId },
        status:
          status === 'decided'
            ? { in: ['approved', 'changes_requested', 'rejected'] }
            : status,
      },
      include: {
        workItem: {
          select: { id: true, identifier: true, title: true, stateId: true },
        },
        rule: { select: { id: true, approverRole: true } },
        fromState: { select: { id: true, name: true } },
        toState: { select: { id: true, name: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    const requesterIds = Array.from(
      new Set(requests.map((request) => request.requestedById)),
    );
    const projectId = await this.resolveProjectId(spaceId);
    const members = projectId
      ? await this.prisma.projectMember.findMany({
          where: { projectId, userId: { in: requesterIds } },
          select: {
            userId: true,
            user: {
              select: { email: true, profile: { select: { name: true } } },
            },
          },
        })
      : [];
    const requesterMap = new Map(
      members.map((member) => [member.userId, member.user]),
    );
    return requests.map((request) => ({
      ...request,
      requestedBy: requesterMap.get(request.requestedById) ?? null,
    }));
  }

  async enableReviewModule(spaceId: string) {
    const projectId = await this.resolveProjectId(spaceId);
    if (!projectId) return;
    const project = await this.prisma.project.findUnique({
      where: { id: projectId },
      select: { modules: true },
    });
    if (!project || project.modules.includes('review')) return;
    await this.prisma.project.update({
      where: { id: projectId },
      data: { modules: Array.from(new Set([...project.modules, 'review'])) },
    });
  }

  findRequest(spaceId: string, requestId: string) {
    return this.prisma.workItemApprovalRequest.findFirst({
      where: { id: requestId, workItem: { spaceId } },
      include: { workItem: true, rule: true },
    });
  }

  async decideRequest(
    requestId: string,
    status: DecideApprovalRequestDto['status'],
    decidedById: string,
    decisionNote?: string,
  ) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.workItemApprovalRequest.findUnique({
        where: { id: requestId },
        include: { workItem: true },
      });
      if (!request) return null;

      const now = new Date();
      if (status === 'approved') {
        await tx.workItem.updateMany({
          where: { id: request.workItemId, stateId: request.fromStateId },
          data: {
            stateId: request.toStateId,
          },
        });
      }

      return tx.workItemApprovalRequest.update({
        where: { id: requestId },
        data: {
          status,
          decidedById,
          decisionNote: decisionNote || null,
          decidedAt: now,
        },
        include: {
          workItem: {
            select: { id: true, identifier: true, title: true, stateId: true },
          },
          fromState: { select: { id: true, name: true } },
          toState: { select: { id: true, name: true } },
        },
      });
    });
  }
}
