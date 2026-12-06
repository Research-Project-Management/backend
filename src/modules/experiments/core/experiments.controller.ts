import {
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
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import { ExperimentsAccessService } from './access.service';
import { CreateExperimentDto, UpdateExperimentDto } from './experiment.dto';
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
  ) {
    const resolved = await this.access.resolveSpaceAccess(
      userId,
      spaceId,
      'read',
    );
    return this.service.list(resolved, includeDeleted === 'true');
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
}
