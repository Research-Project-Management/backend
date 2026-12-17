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
import type { ArtifactKind, ArtifactRole, ArtifactStage } from '@prisma/client';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { ExperimentsAccessService } from '../core/access.service';
import {
  ARTIFACT_KINDS,
  ARTIFACT_STAGES,
} from '../core/types/experiments.type';
import {
  CompleteArtifactUploadDto,
  CreateArtifactDto,
  LinkArtifactDto,
  PresignArtifactUploadDto,
} from './artifact.dto';
import { ArtifactService } from './artifact.service';
import {
  ArtifactBaseResponseDto,
  ArtifactCompleteUploadResponseDto,
  ArtifactDownloadInfoResponseDto,
  ArtifactPresignResponseDto,
  ArtifactResponseDto,
  ArtifactRunLinkRowResponseDto,
  DeleteArtifactResponseDto,
  UnlinkArtifactResponseDto,
} from './artifacts-response.dto';

@ApiTags('Experiment Artifacts')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-artifacts')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ArtifactsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly service: ArtifactService,
  ) {}

  @Get()
  @ApiEnvelopeResponse(ArtifactResponseDto, { isArray: true })
  @RequirePermission(Permission.EXPERIMENT_READ)
  async list(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Query('kind') kind?: ArtifactKind,
    @Query('stage') stage?: ArtifactStage,
  ) {
    if (
      kind !== undefined &&
      !(ARTIFACT_KINDS as readonly string[]).includes(kind)
    ) {
      throw new BadRequestException(`Invalid artifact kind "${kind}"`);
    }
    if (
      stage !== undefined &&
      !(ARTIFACT_STAGES as readonly string[]).includes(stage)
    ) {
      throw new BadRequestException(`Invalid artifact stage "${stage}"`);
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.list(resolved, kind, stage);
  }

  @Get(':id')
  @ApiEnvelopeResponse(ArtifactResponseDto)
  @RequirePermission(Permission.EXPERIMENT_READ)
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

  @Get(':id/download')
  @ApiEnvelopeResponse(ArtifactDownloadInfoResponseDto)
  @RequirePermission(Permission.EXPERIMENT_READ)
  async getDownloadInfo(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.getDownloadInfo(resolved, id);
  }

  @Post()
  @ApiEnvelopeResponse(ArtifactBaseResponseDto, { status: HttpStatus.CREATED })
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  async create(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CreateArtifactDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.create({ ...dto, spaceId: resolved, userId });
  }

  @Post('presign')
  @ApiEnvelopeResponse(ArtifactPresignResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  async presignUpload(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: PresignArtifactUploadDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.presignUpload({ ...dto, spaceId: resolved, userId });
  }

  @Post('complete')
  @ApiEnvelopeResponse(ArtifactCompleteUploadResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_CREATE)
  async completeUpload(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Body() dto: CompleteArtifactUploadDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.completeUpload({ ...dto, spaceId: resolved, userId });
  }

  @Patch(':id/stage')
  @ApiEnvelopeResponse(ArtifactResponseDto)
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  async updateStage(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body('stage') stage?: ArtifactStage,
  ) {
    if (!stage || !(ARTIFACT_STAGES as readonly string[]).includes(stage)) {
      throw new BadRequestException(
        `Invalid artifact stage; expected one of: ${ARTIFACT_STAGES.join(', ')}`,
      );
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.updateStage(resolved, id, stage);
  }

  @Delete(':id')
  @ApiEnvelopeResponse(DeleteArtifactResponseDto)
  @RequirePermission(Permission.EXPERIMENT_DELETE)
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

  @Post(':id/links')
  @ApiEnvelopeResponse(ArtifactRunLinkRowResponseDto, {
    status: HttpStatus.CREATED,
  })
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  async linkToRun(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Body() dto: LinkArtifactDto,
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.linkToRun(resolved, id, dto.runId, dto.role);
  }

  @Delete(':id/links')
  @ApiEnvelopeResponse(UnlinkArtifactResponseDto)
  @RequirePermission(Permission.EXPERIMENT_UPDATE)
  async unlinkFromRun(
    @CurrentUser('id') userId: string,
    @Param('spaceId') spaceId: string,
    @Param('id') id: string,
    @Query('runId') runId?: string,
    @Query('role') role?: ArtifactRole,
  ) {
    if (!runId || (role !== 'input' && role !== 'output')) {
      throw new BadRequestException(
        'Query params runId and role (input|output) are required',
      );
    }
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'write',
    );
    return this.service.unlinkFromRun(resolved, id, runId, role);
  }
}
