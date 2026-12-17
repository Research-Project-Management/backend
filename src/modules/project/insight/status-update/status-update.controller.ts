import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  CurrentMember,
  MemberAccessContext,
  Permission,
  ProjectRoles,
  RequirePermission,
} from '@/modules/identity/authz';
import { ProjectUpdateService } from './status-update.service';
import { CreateProjectUpdateDto } from './dto/create-status-update.dto';
import { UpdateProjectUpdateDto } from './dto/update-status-update.dto';
import {
  DeleteProjectUpdateResponseDto,
  ProjectUpdateResponseDto,
} from './dto/status-update-response.dto';

@ApiTags('Project Updates')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, AuthzGuard)
@Controller('api/v1/spaces/:spaceId/project-updates')
export class ProjectUpdateController {
  constructor(private readonly service: ProjectUpdateService) {}

  @Get()
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary: 'List all project updates (chronological)',
  })
  @ApiEnvelopeResponse(ProjectUpdateResponseDto, {
    isArray: true,
    description: 'List of project updates',
  })
  getUpdates(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.service.getUpdates(spaceId);
  }

  @Get('latest')
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get the latest project update' })
  @ApiEnvelopeResponse(ProjectUpdateResponseDto, {
    nullable: true,
    description: 'Latest project update or null',
  })
  getLatestUpdate(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.service.getLatestUpdate(spaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Post a new project update' })
  @ApiEnvelopeResponse(ProjectUpdateResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Project update created successfully',
  })
  createUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectUpdateDto,
  ) {
    return this.service.createUpdate(spaceId, userId, dto);
  }

  @Patch(':updateId')
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Edit an existing project update' })
  @ApiEnvelopeResponse(ProjectUpdateResponseDto, {
    description: 'Project update updated successfully',
  })
  updateUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser('id') userId: string,
    @CurrentMember() member: MemberAccessContext | undefined,
    @Body() dto: UpdateProjectUpdateDto,
  ) {
    return this.service.updateUpdate(
      spaceId,
      updateId,
      dto,
      userId,
      member?.role,
    );
  }

  @Delete(':updateId')
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Delete a project update' })
  @ApiEnvelopeResponse(DeleteProjectUpdateResponseDto, {
    description: 'Project update deleted successfully',
  })
  deleteUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser('id') userId: string,
    @CurrentMember() member: MemberAccessContext | undefined,
  ) {
    return this.service.deleteUpdate(spaceId, updateId, userId, member?.role);
  }
}
