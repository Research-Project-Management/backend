import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ArchiveService } from './archive.service';
import {
  BulkArchiveProjectItemsDto,
  BulkDeleteProjectArchivesDto,
  BulkRestoreProjectArchivesDto,
  ProjectScopedArchivesResponseDto,
  QueryProjectArchivesDto,
} from './dto/archive.dto';
import {
  ArchiveItemsOutcomeDto,
  DeleteArchivesOutcomeDto,
  RestoreArchivesOutcomeDto,
} from './dto/archive-response.dto';

@ApiTags('Personal Work Item Archives')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/work-items/archives')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class PersonalWorkItemArchiveController {
  constructor(private readonly archiveService: ArchiveService) {}

  @Get()
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'List archived work items in the resolved space' })
  @ApiEnvelopeResponse(ProjectScopedArchivesResponseDto, {
    description: 'Archived work items',
  })
  list(
    @ResolvedSpace() spaceId: string,
    @Query() query: QueryProjectArchivesDto,
  ) {
    return this.archiveService.getProjectArchives(spaceId, query);
  }

  @Post()
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Archive work items in the resolved space' })
  @ApiEnvelopeResponse(ArchiveItemsOutcomeDto, {
    description: 'Archived work items count',
  })
  archive(
    @ResolvedSpace() spaceId: string,
    @Body() dto: BulkArchiveProjectItemsDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.archiveProjectItems(spaceId, dto, userId);
  }

  @Post('restore')
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Restore archived work items in the resolved space',
  })
  @ApiEnvelopeResponse(RestoreArchivesOutcomeDto, {
    description: 'Restored work items count',
  })
  restore(
    @ResolvedSpace() spaceId: string,
    @Body() dto: BulkRestoreProjectArchivesDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.restoreProjectItems(spaceId, dto, userId);
  }

  @Delete()
  @RequirePermission(Permission.WORK_ITEM_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Move archived work items to the resolved space trash',
  })
  @ApiEnvelopeResponse(DeleteArchivesOutcomeDto, {
    description: 'Moved work items to trash',
  })
  moveToTrash(
    @ResolvedSpace() spaceId: string,
    @Body() dto: BulkDeleteProjectArchivesDto,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.deleteProjectArchives(spaceId, dto, userId);
  }
}
