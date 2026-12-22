import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Put,
  UseGuards,
  Query,
} from '@nestjs/common';
import { WorkItemApprovalStatus } from '@prisma/client';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import {
  CreateTransitionApprovalRuleDto,
  UpdateTransitionApprovalRuleDto,
  DecideApprovalRequestDto,
} from './dto/approval.dto';
import { ApprovalService } from './approval.service';

@ApiTags('Work Item Approvals')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class ApprovalController {
  constructor(private readonly approvalService: ApprovalService) {}

  @Get('spaces/:spaceId/approval-rules')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'List transition approval rules' })
  @ApiEnvelopeResponse(Object, { description: 'Transition approval rules' })
  listRules(@ResolvedSpace() spaceId: string) {
    return this.approvalService.listRules(spaceId);
  }

  @Post('spaces/:spaceId/approval-rules')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({ summary: 'Create a transition approval rule' })
  @ApiEnvelopeResponse(Object, { description: 'Created approval rule' })
  createRule(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() input: CreateTransitionApprovalRuleDto,
  ) {
    return this.approvalService.createRule(spaceId, userId, input);
  }

  @Put('spaces/:spaceId/approval-rules/:ruleId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({ summary: 'Update a transition approval rule' })
  @ApiEnvelopeResponse(Object, { description: 'Updated approval rule' })
  updateRule(
    @ResolvedSpace() spaceId: string,
    @Param('ruleId') ruleId: string,
    @Body() input: UpdateTransitionApprovalRuleDto,
  ) {
    return this.approvalService.updateRule(spaceId, ruleId, input);
  }

  @Delete('spaces/:spaceId/approval-rules/:ruleId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({ summary: 'Delete a transition approval rule' })
  @ApiEnvelopeResponse(Object, { description: 'Deleted approval rule' })
  deleteRule(
    @ResolvedSpace() spaceId: string,
    @Param('ruleId') ruleId: string,
  ) {
    return this.approvalService.deleteRule(spaceId, ruleId);
  }

  @Get('spaces/:spaceId/approval-requests')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'List pending Work Item approval requests' })
  @ApiEnvelopeResponse(Object, { description: 'Pending approval requests' })
  listRequests(
    @ResolvedSpace() spaceId: string,
    @CurrentUser('id') userId: string,
    @Query('status') status?: WorkItemApprovalStatus | 'decided',
  ) {
    return this.approvalService.listRequests(spaceId, userId, status);
  }

  @Post('spaces/:spaceId/approval-requests/:requestId/decision')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_APPROVE)
  @ApiOperation({ summary: 'Decide a Work Item approval request' })
  @ApiEnvelopeResponse(Object, { description: 'Approval request decision' })
  decideRequest(
    @ResolvedSpace() spaceId: string,
    @Param('requestId') requestId: string,
    @CurrentUser('id') userId: string,
    @Body() input: DecideApprovalRequestDto,
  ) {
    return this.approvalService.decideRequest(
      spaceId,
      requestId,
      userId,
      input,
    );
  }
}
