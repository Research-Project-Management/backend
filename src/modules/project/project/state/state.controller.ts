import {
  Controller,
  Get,
  Post,
  Patch,
  Put,
  Delete,
  Param,
  Body,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiQuery,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import { StateService } from './state.service';
import { UpdateProjectStateDto } from './dto/update-project-state.dto';
import {
  DefaultProjectStateTemplateDto,
  DeleteProjectStateResponseDto,
  ProjectCurrentStateResponseDto,
  ProjectStateItemResponseDto,
} from './dto/project-state-response.dto';
import {
  CreateProjectStateDto,
  UpdateProjectStateItemDto,
  ReorderProjectStatesDto,
} from './dto/project-state.dto';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Project States')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard)
@Controller('api/v1')
@RequireProjectSpace()
export class StateController {
  constructor(private readonly stateService: StateService) {}

  // ── System Defaults Template ─────────────────────────────────────────────────

  @Get('projects/settings/states/default-template')
  @ApiOperation({
    summary: 'List default research project state templates',
  })
  @ApiEnvelopeResponse(DefaultProjectStateTemplateDto, {
    isArray: true,
    description: 'Default research project state templates',
  })
  getDefaultStatesTemplate() {
    return this.stateService.getDefaultStatesTemplate();
  }

  // ── Project Specific States (Customizable & Drag-and-Drop Reorderable) ──────

  @Get('spaces/:spaceId/settings/states')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary:
      'List all states configured for a project, sorted by sequence for drag & drop UI',
  })
  @ApiEnvelopeResponse(ProjectStateItemResponseDto, {
    isArray: true,
    description: 'Array of project states ordered by sequence ASC',
  })
  getProjectStates(@ResolvedSpace() projectId: string) {
    return this.stateService.getProjectStates(projectId);
  }

  @Post('spaces/:spaceId/settings/states')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Create a new custom state for the project (Owner only)',
  })
  @ApiEnvelopeResponse(ProjectStateItemResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Created project state',
  })
  createProjectState(
    @ResolvedSpace() projectId: string,
    @Body() dto: CreateProjectStateDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.stateService.createCustomState(projectId, dto, actorId);
  }

  @Patch('spaces/:spaceId/settings/states/:stateId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary:
      'Update a project state name, color, description, or sequence (Owner only)',
  })
  @ApiEnvelopeResponse(ProjectStateItemResponseDto, {
    description: 'Updated project state',
  })
  updateProjectStateItem(
    @ResolvedSpace() projectId: string,
    @Param('stateId') stateId: string,
    @Body() dto: UpdateProjectStateItemDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.stateService.updateCustomState(
      projectId,
      stateId,
      dto,
      actorId,
    );
  }

  @Post('spaces/:spaceId/settings/states/reset')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary:
      'Reset project states to the 8 standard default research states (Owner only)',
  })
  @ApiEnvelopeResponse(ProjectStateItemResponseDto, {
    isArray: true,
    description: 'Reset project states',
  })
  resetProjectStates(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
  ) {
    return this.stateService.resetProjectStates(projectId, actorId);
  }

  @Put('spaces/:spaceId/settings/states/reorder')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary: 'Reorder project states sequence after drag & drop (Owner only)',
  })
  @ApiEnvelopeResponse(ProjectStateItemResponseDto, {
    isArray: true,
    description: 'Reordered project states',
  })
  reorderProjectStates(
    @ResolvedSpace() projectId: string,
    @Body() dto: ReorderProjectStatesDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.stateService.reorderStates(projectId, dto, actorId);
  }

  @Delete('spaces/:spaceId/settings/states/:stateId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary:
      'Permanently delete a custom state with optional fallback state migration (Owner only)',
  })
  @ApiEnvelopeResponse(DeleteProjectStateResponseDto, {
    description: 'Deleted state confirmation',
  })
  @ApiQuery({
    name: 'fallbackStateId',
    required: false,
    description:
      'Target state ID to move project into if currently at state being deleted',
  })
  deleteProjectState(
    @ResolvedSpace() projectId: string,
    @Param('stateId') stateId: string,
    @Query('fallbackStateId') fallbackStateId?: string,
    @CurrentUser('id') actorId?: string,
  ) {
    return this.stateService.deleteCustomState(
      projectId,
      stateId,
      fallbackStateId,
      actorId,
    );
  }

  // ── Project State & Transitions ─────────────────────────────────────────────

  @Get('spaces/:spaceId/settings/state')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary: 'Get current state of a research project',
  })
  @ApiEnvelopeResponse(ProjectCurrentStateResponseDto, {
    description: 'Current project state details',
  })
  getProjectState(@ResolvedSpace() projectId: string) {
    return this.stateService.getProjectCurrentState(projectId);
  }

  @Patch('spaces/:spaceId/settings/state')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({
    summary: 'Update research project state by stateId (Owner only)',
  })
  @ApiEnvelopeResponse(ProjectCurrentStateResponseDto, {
    description: 'Updated project state',
  })
  updateProjectState(
    @ResolvedSpace() projectId: string,
    @Body() dto: UpdateProjectStateDto,
    @CurrentUser('id') actorId: string,
  ) {
    return this.stateService.transitionToState(projectId, dto.stateId, actorId);
  }
}
