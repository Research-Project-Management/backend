import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { isUUID } from 'class-validator';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from './access.service';
import {
  CreateExperimentDto,
  LinkExperimentWorkItemDto,
  UpdateExperimentDto,
} from './experiment.dto';
import { ExperimentService } from './experiment.service';
import {
  AcmDomainSpecResponseDto,
  EvaluationCapabilityResponseDto,
  ExperimentDeleteResponseDto,
  ExperimentDeletionImpactResponseDto,
  ExperimentPermanentDeleteResponseDto,
  ExperimentResponseDto,
  ExperimentWithCountResponseDto,
  ExperimentWorkItemResponseDto,
  LibraryPaperSummaryResponseDto,
  UnlinkWorkItemResponseDto,
  WorkItemEntityLinkResponseDto,
  WorkItemLinkListItemResponseDto,
} from './experiments-response.dto';

@ApiTags('Experiments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiments')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ExperimentsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly service: ExperimentService,
  ) {}

  @Get()
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ExperimentWithCountResponseDto, { isArray: true })
  async list(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('includeDeleted') includeDeleted?: string,
    @Query('paperRefId') paperRefId?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.list(
      resolved,
      includeDeleted === 'true',
      paperRefId?.trim() || undefined,
    );
  }

  @Get('domains')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(AcmDomainSpecResponseDto, { isArray: true })
  async listDomains(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    await this.access.resolveSpaceAccess(userId, spaceId, 'read');
    return this.service.listDomainSpecs();
  }

  @Get('evaluation-capabilities')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(EvaluationCapabilityResponseDto, { isArray: true })
  async listEvaluationCapabilities(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
  ) {
    await this.access.resolveSpaceAccess(userId, spaceId, 'read');
    return this.service.listEvaluationCapabilities();
  }

  @Get('library-papers')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(LibraryPaperSummaryResponseDto, { isArray: true })
  async searchLibraryPapers(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('search') search?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.searchLibraryPapers(userId, resolved, search);
  }

  @Get('work-items')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ExperimentWorkItemResponseDto, { isArray: true })
  async listWorkItems(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('search') search?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.listProjectWorkItems(resolved, search);
  }

  @Get('work-item-links')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(WorkItemLinkListItemResponseDto, { isArray: true })
  async listWorkItemLinks(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('workItemId') workItemId?: string,
    @Query('entityId') entityId?: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.listWorkItemLinks(resolved, workItemId, entityId);
  }

  @Post('work-item-links')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(WorkItemEntityLinkResponseDto, {
    status: HttpStatus.CREATED,
  })
  async linkWorkItem(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: LinkExperimentWorkItemDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.linkWorkItem(resolved, dto);
  }

  @Delete('work-item-links')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(UnlinkWorkItemResponseDto)
  async unlinkWorkItem(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('workItemId') workItemId?: string,
    @Query('entityId') entityId?: string,
  ) {
    if (!workItemId || !entityId || !isUUID(workItemId) || !isUUID(entityId)) {
      throw new BadRequestException(
        'Query params workItemId and entityId must be valid UUIDs',
      );
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.unlinkWorkItem(resolved, workItemId, entityId);
  }

  @Get(':id/impact')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ExperimentDeletionImpactResponseDto)
  async getImpact(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.getImpact(resolved, id);
  }

  @Get(':id')
  @RequirePermission(Permission.EXPERIMENT_READ)
  @ApiEnvelopeResponse(ExperimentWithCountResponseDto)
  async getById(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.getById(resolved, id);
  }

  @Post()
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  @ApiEnvelopeResponse(ExperimentResponseDto, { status: HttpStatus.CREATED })
  async create(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateExperimentDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.create({ ...dto, spaceId: resolved, userId });
  }

  @Patch(':id')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(ExperimentWithCountResponseDto)
  async update(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: UpdateExperimentDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.update(resolved, id, dto);
  }

  @Delete(':id')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(ExperimentDeleteResponseDto)
  async remove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.softDelete(resolved, id);
  }

  @Post(':id/restore')
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  @ApiEnvelopeResponse(ExperimentWithCountResponseDto)
  async restore(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.restore(resolved, id);
  }

  @Delete(':id/permanent')
  @RequirePermission(Permission.EXPERIMENT_DELETE)
  @ApiEnvelopeResponse(ExperimentPermanentDeleteResponseDto)
  async hardRemove(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.hardDelete(resolved, id);
  }
}
