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
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { RelationService } from './relation.service';
import { AddRelationDto, RelationResponseDto } from './dto/relation.dto';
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
  @ApiResponse({
    status: 200,
    description: 'Project CPM analysis and dependency violations',
  })
  async getProjectCpm(@ResolvedSpace() spaceId: string) {
    return this.relationService.getProjectCpmAnalysis(spaceId);
  }

  @Get('work-items/:workItemId/relations')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_READ)
  @ApiOperation({ summary: 'Get all relations and blockers for a work item' })
  @ApiResponse({ status: 200, description: 'List of enriched relations' })
  async getRelations(@Param('workItemId') workItemId: string) {
    return this.relationService.getWorkItemRelations(workItemId);
  }

  @Post('work-items/:workItemId/relations')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Add a bidirectional relation to a work item' })
  @ApiResponse({
    status: 201,
    description: 'Relation added',
    type: RelationResponseDto,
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
  @ApiResponse({
    status: 200,
    description: 'Relation removed',
    type: RelationResponseDto,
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
  @ApiResponse({
    status: 200,
    description: 'List of relations with violation status and reason',
  })
  async getViolations(@Param('workItemId') workItemId: string) {
    return this.relationService.getViolatedRelations(workItemId);
  }
}
