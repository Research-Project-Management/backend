import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { RelationService } from './relation.service';
import { AddRelationDto, RelationResponseDto } from './dto/relation.dto';
import {
  CpmAnalysisSwaggerResponseDto,
  WorkItemRelationsListResponseDto,
  WorkItemViolationsResponseDto,
} from './dto/relation-response.dto';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Work Item Relations')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class RelationController {
  constructor(private readonly relationService: RelationService) {}

  @Get('spaces/:spaceId/work-items/cpm')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary:
      'Compute server-side Critical Path Method (CPM), DAG topological sort, cycle detection, and schedule violations for a project',
  })
  @ApiEnvelopeResponse(CpmAnalysisSwaggerResponseDto, {
    description: 'Project CPM analysis and dependency violations',
  })
  async getProjectCpm(@ResolvedSpace() spaceId: string) {
    return this.relationService.getProjectCpmAnalysis(spaceId);
  }

  @Get('work-items/:workItemId/relations')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get all relations and blockers for a work item' })
  @ApiEnvelopeResponse(WorkItemRelationsListResponseDto, {
    description: 'List of enriched relations',
  })
  async getRelations(@Param('workItemId') workItemId: string) {
    return this.relationService.getWorkItemRelations(workItemId);
  }

  @Post('work-items/:workItemId/relations')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Add a bidirectional relation to a work item' })
  @ApiEnvelopeResponse(RelationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Relation added',
  })
  async addRelation(
    @Param('workItemId') workItemId: string,
    @Body() addRelationDto: AddRelationDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.relationService.addRelation(workItemId, addRelationDto, userId);
  }

  @Delete('work-items/:workItemId/relations/:targetWorkItemId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Remove a bidirectional relation from a work item' })
  @ApiEnvelopeResponse(RelationResponseDto, {
    description: 'Relation removed',
  })
  async removeRelation(
    @Param('workItemId') workItemId: string,
    @Param('targetWorkItemId') targetWorkItemId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.relationService.removeRelation(
      workItemId,
      targetWorkItemId,
      userId,
    );
  }

  @Get('work-items/:workItemId/relations/violations')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({
    summary: 'Get violated timeline-dependency relations for a work item',
  })
  @ApiEnvelopeResponse(WorkItemViolationsResponseDto, {
    description: 'List of relations with violation status and reason',
  })
  async getViolations(@Param('workItemId') workItemId: string) {
    return this.relationService.getViolatedRelations(workItemId);
  }
}
