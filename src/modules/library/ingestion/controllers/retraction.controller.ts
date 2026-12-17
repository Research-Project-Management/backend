import {
  Controller,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  RetractionDatabaseStatsResponseDto,
  SeedRetractionDatabaseResponseDto,
  RetractionStatsResponseDto,
  CheckLibraryRetractionsResponseDto,
  RetractionSyncResultResponseDto,
  RetractionCheckResultResponseDto,
} from '@/modules/library/ingestion/dto/retraction-response.dto';
import { LibraryItemResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  NoProjectContext,
  OperatorGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  FlagRetractionDto,
  BatchCheckRetractionDto,
  SyncRetractionDto,
} from '@/modules/library/ingestion/dto/retraction.dto';
import { RetractionService } from '@/modules/library/ingestion/services/retraction.service';
import { normalizeProjectSpaceId } from '@/modules/library/core';

@ApiTags('Library Retraction')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/retraction')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class RetractionController {
  private lastForceSeedAt = 0;
  private static readonly FORCE_SEED_COOLDOWN_MS = 15 * 60 * 1000;

  constructor(private readonly service: RetractionService) {}

  @Get('database/stats')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get local retraction database statistics' })
  @ApiEnvelopeResponse(RetractionDatabaseStatsResponseDto)
  async getDatabaseStats() {
    return this.service.getDatabaseStats();
  }

  @Post('database/seed')
  @UseGuards(OperatorGuard)
  @NoProjectContext()
  @ApiOperation({ summary: 'Seed or synchronize local retraction database' })
  @ApiEnvelopeResponse(SeedRetractionDatabaseResponseDto, {
    status: HttpStatus.CREATED,
  })
  async seedDatabase(
    @CurrentUser('id') _userId: string,
    @Body('force') force?: boolean,
  ) {
    const allowForce =
      Boolean(force) &&
      Date.now() - this.lastForceSeedAt >
        RetractionController.FORCE_SEED_COOLDOWN_MS;
    if (allowForce) {
      this.lastForceSeedAt = Date.now();
    }
    return this.service.seedDatabase(allowForce);
  }

  @Get('items')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List retracted library items' })
  @ApiEnvelopeResponse(LibraryItemResponseDto, { isArray: true })
  async getRetractedItems(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.getRetractedItems(userId, effectiveProjectId);
  }

  @Get('stats')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get retraction statistics for the library' })
  @ApiEnvelopeResponse(RetractionStatsResponseDto)
  async getStats(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.getStats(userId, effectiveProjectId);
  }

  @Post('check-all')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Scan library items for retraction notices' })
  @ApiEnvelopeResponse(CheckLibraryRetractionsResponseDto, {
    status: HttpStatus.CREATED,
  })
  async checkLibrary(
    @CurrentUser('id') userId: string,
    @Body() dto: BatchCheckRetractionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.checkLibrary(userId, dto, effectiveProjectId);
  }

  @Post('sync')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Synchronize stale library items with retraction records',
  })
  @ApiEnvelopeResponse(RetractionSyncResultResponseDto, {
    status: HttpStatus.CREATED,
  })
  async syncLibrary(
    @CurrentUser('id') userId: string,
    @Body() dto?: SyncRetractionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.syncLibrary(userId, effectiveProjectId, {
      maxDays: dto?.maxDays ? dto.maxDays : undefined,
      limit: dto?.limit ? dto.limit : undefined,
    });
  }

  @Post('items/:itemId/check')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Check retraction status for a single library item',
  })
  @ApiEnvelopeResponse(RetractionCheckResultResponseDto, {
    status: HttpStatus.CREATED,
  })
  async checkItem(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.checkItem(userId, itemId, effectiveProjectId);
  }

  @Post('items/:itemId/flag')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Manually flag a library item as retracted' })
  @ApiEnvelopeResponse(LibraryItemResponseDto, { status: HttpStatus.CREATED })
  async setManualFlag(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Body() dto: FlagRetractionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.setManualFlag(userId, itemId, dto, effectiveProjectId);
  }

  @Delete('items/:itemId/flag')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Remove manual retraction flag from a library item',
  })
  @ApiEnvelopeResponse(LibraryItemResponseDto)
  async removeManualFlag(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.service.removeManualFlag(userId, itemId, effectiveProjectId);
  }
}
