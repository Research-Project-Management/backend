import { Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  ProjectRoles,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ArchiveService } from './archive.service';
import {
  ArchiveProjectMutationResponseDto,
  ArchivedProjectsListResponseDto,
} from './dto/archive-response.dto';

@ApiTags('Project Archiving')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('api/v1')
export class ArchiveController {
  constructor(private readonly archiveService: ArchiveService) {}

  @Get('projects/archived')
  @ApiOperation({ summary: 'List all archived projects for current user' })
  @ApiEnvelopeResponse(ArchivedProjectsListResponseDto, {
    description: 'List of archived projects',
  })
  getArchivedProjects(@CurrentUser('id') userId: string) {
    return this.archiveService.findArchived(userId);
  }

  @Patch('spaces/:spaceId/project/archive')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Archive a project (freezes data and hides from active lists)',
  })
  @ApiEnvelopeResponse(ArchiveProjectMutationResponseDto, {
    description: 'Project archived successfully',
  })
  archiveProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.archive(projectId, userId);
  }

  @Patch('spaces/:spaceId/project/unarchive')
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({ summary: 'Unarchive/restore a project to active status' })
  @ApiEnvelopeResponse(ArchiveProjectMutationResponseDto, {
    description: 'Project restored from archive successfully',
  })
  unarchiveProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.archiveService.unarchive(projectId, userId);
  }
}
