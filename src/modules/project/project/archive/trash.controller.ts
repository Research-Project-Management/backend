import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ArchiveRepository } from './archive.repository';
import {
  QueryWorkItemTrashDto,
  RestoreWorkItemTrashDto,
} from './dto/archive.dto';

@ApiTags('Work Item Trash')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/work-items/trash')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class WorkItemTrashController {
  constructor(private readonly archiveRepository: ArchiveRepository) {}

  @Get()
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'List deleted work items in project trash' })
  @ApiEnvelopeResponse(Object, { description: 'Deleted work items' })
  async list(
    @ResolvedSpace() spaceId: string,
    @Query() query: QueryWorkItemTrashDto,
  ) {
    return {
      workItems: await this.archiveRepository.findTrashedWorkItems(
        spaceId,
        query.search,
      ),
    };
  }

  @Post('restore')
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @ApiOperation({ summary: 'Restore deleted work items from project trash' })
  @ApiEnvelopeResponse(Object, { description: 'Restored work items count' })
  async restore(
    @ResolvedSpace() spaceId: string,
    @Body() input: RestoreWorkItemTrashDto,
    @CurrentUser('id') _actorId: string,
  ) {
    const restored = await this.archiveRepository.restoreTrashedWorkItems(
      spaceId,
      input.workItemIds,
    );
    return {
      restoredWorkItems: restored,
      message: `Restored ${restored} work item(s)`,
    };
  }
}
