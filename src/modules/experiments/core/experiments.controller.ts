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
import { isUUID } from 'class-validator';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import { ExperimentsAccessService } from './access.service';
import {
  CreateExperimentDto,
  LinkExperimentWorkItemDto,
  UpdateExperimentDto,
} from './experiment.dto';
import { ExperimentService } from './experiment.service';

@ApiTags('Experiments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/experiments')
@UseGuards(JwtAuthGuard)
export class ExperimentsController {
  constructor(
    private readonly access: ExperimentsAccessService,
    private readonly service: ExperimentService,
  ) {}

  @Get()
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

  @Get('library-papers')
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
