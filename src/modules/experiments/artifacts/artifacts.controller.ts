import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { ArtifactKind, ArtifactRole, ArtifactStage } from '@prisma/client';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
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

@ApiTags('Experiment Artifacts')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiment-artifacts')
@UseGuards(JwtAuthGuard)
export class ArtifactsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly service: ArtifactService,
  ) {}

  @Get()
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
