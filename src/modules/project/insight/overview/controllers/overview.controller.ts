import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ProjectOverviewSwaggerDto } from '../dto/project-overview-response.dto';
import {
  AddOverviewAttachmentDto,
  AddOverviewLinkDto,
  OverviewAttachmentDto,
  OverviewLayoutResponseDto,
  OverviewLinkDto,
  OverviewResourcesResponseDto,
  UpdateOverviewLayoutDto,
} from '../dto/overview-resource.dto';
import { OverviewService } from '../overview.service';
import type { ProjectOverview } from '../types/overview.types';

@ApiTags('Project Overview')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.PROJECT_READ)
@Controller('api/v1/spaces/:spaceId/overview')
export class OverviewController {
  constructor(private readonly overviewService: OverviewService) {}

  @Get()
  @ApiOperation({
    summary:
      'Get project identity, lifecycle state, progress summaries, contributors, and recent assets',
  })
  @ApiEnvelopeResponse(ProjectOverviewSwaggerDto, {
    description: 'Project overview payload',
  })
  getProjectOverview(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
  ): Promise<ProjectOverview> {
    return this.overviewService.getProjectOverview(spaceId);
  }

  @Get('resources')
  @ApiOperation({ summary: 'List project overview links and attachments' })
  @ApiEnvelopeResponse(OverviewResourcesResponseDto)
  getResources(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.overviewService.getResources(spaceId);
  }

  @Post('links')
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Add a link to project overview' })
  @ApiEnvelopeResponse(OverviewLinkDto, { status: 201 })
  addLink(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: AddOverviewLinkDto,
    @CurrentUser() user?: { id?: string },
  ) {
    return this.overviewService.addLink(spaceId, body, user?.id);
  }

  @Post('attachments')
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Add an attachment to project overview' })
  @ApiEnvelopeResponse(OverviewAttachmentDto, { status: 201 })
  addAttachment(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body()
    body: AddOverviewAttachmentDto,
    @CurrentUser() user?: { id?: string },
  ) {
    return this.overviewService.addAttachment(spaceId, body, user?.id);
  }

  @Delete('resources/:resourceId')
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({
    summary: 'Delete a link or attachment from project overview',
  })
  removeResource(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('resourceId', ParseUUIDPipe) resourceId: string,
  ) {
    return this.overviewService.removeResource(spaceId, resourceId);
  }

  @Get('layout')
  @ApiOperation({ summary: 'Get project overview widget layout' })
  @ApiEnvelopeResponse(OverviewLayoutResponseDto)
  getLayout(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.overviewService.getLayout(spaceId);
  }

  @Patch('layout')
  @RequirePermission(Permission.PROJECT_UPDATE)
  @ApiOperation({ summary: 'Save project overview widget layout' })
  @ApiEnvelopeResponse(OverviewLayoutResponseDto)
  updateLayout(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Body() body: UpdateOverviewLayoutDto,
  ) {
    return this.overviewService.updateLayout(spaceId, body.layout ?? []);
  }
}
