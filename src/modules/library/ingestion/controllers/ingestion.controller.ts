import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Headers,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
  Optional,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  IngestionAcceptedResponseDto,
  IngestionRunSnapshotResponseDto,
  IngestionRunProgressResponseDto,
  RetryIngestionRunResponseDto,
  IngestionResultResponseDto,
  CapturedUrlResponseDto,
} from '@/modules/library/ingestion/dto/ingestion-response.dto';
import { ParsedFeedResponseDto } from '@/modules/library/ingestion/dto/feeds-response.dto';
import { LibraryItemResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';
import { isUUID } from 'class-validator';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  IngestionSubmissionDto,
  UnifiedIngestionDto,
  CaptureUrlDto,
  ConfirmCapturedUrlDto,
} from '@/modules/library/ingestion/dto/ingestion.dto';
import { FetchAcademicFeedDto } from '@/modules/library/ingestion/dto/feeds.dto';
import { IngestionService } from '@/modules/library/ingestion/services/ingestion.service';
import { UrlCaptureService } from '@/modules/library/ingestion/services/url-capture.service';
import { FeedRetrievalService } from '@/modules/library/ingestion/services/feed-retrieval.service';

/**
 * Unified Space-Scoped Library Ingestion Controller (`/api/v1/spaces/:spaceId/library/ingestion`).
 */
@ApiTags('Library Ingestion')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/ingestion')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class IngestionController {
  constructor(
    protected readonly ingestionService: IngestionService,
    protected readonly urlCaptureService: UrlCaptureService,
    @Optional() protected readonly feedRetrievalService?: FeedRetrievalService,
  ) {}

  private validateProjectId(projectId?: string): string | undefined {
    const normalized = normalizeProjectSpaceId(projectId);
    if (!normalized) return undefined;
    if (!isUUID(normalized)) {
      throw new BadRequestException('Invalid projectId UUID');
    }
    return normalized;
  }

  @Post('submit')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Submit item ingestion into library' })
  @ApiParam({
    name: 'spaceId',
    required: false,
    type: 'string',
    format: 'uuid',
  })
  @ApiEnvelopeResponse(IngestionAcceptedResponseDto, {
    status: HttpStatus.ACCEPTED,
  })
  async submit(
    @CurrentUser('id') userId: string,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @Body() dto: IngestionSubmissionDto,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const effectiveIdempotencyKey = idempotencyKeyHeader || dto.idempotencyKey;
    const effectiveProjectId =
      this.validateProjectId(paramProjectId) ||
      this.validateProjectId(queryProjectId) ||
      this.validateProjectId(dto.spaceId);

    return this.ingestionService.submitFromDto({
      dto,
      userId,
      projectId: effectiveProjectId,
      idempotencyKey: effectiveIdempotencyKey,
    });
  }

  @Get('runs/:runId')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get ingestion run status' })
  @ApiEnvelopeResponse(IngestionRunSnapshotResponseDto)
  async getStatus(
    @CurrentUser('id') userId: string,
    @Param('runId') runId: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunStatus(
      userId,
      runId,
      this.validateProjectId(paramProjectId || queryProjectId),
    );
  }

  @Get('runs/:runId/progress')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get ingestion run real-time progress' })
  @ApiEnvelopeResponse(IngestionRunProgressResponseDto)
  async getProgress(
    @CurrentUser('id') userId: string,
    @Param('runId') runId: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunProgress(
      userId,
      runId,
      this.validateProjectId(paramProjectId || queryProjectId),
    );
  }

  @Post('runs/:runId/retry')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Retry failed ingestion run' })
  @ApiEnvelopeResponse(RetryIngestionRunResponseDto, {
    status: HttpStatus.ACCEPTED,
  })
  async retry(
    @CurrentUser('id') userId: string,
    @Param('runId') runId: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.retryRun(
      userId,
      runId,
      this.validateProjectId(paramProjectId || queryProjectId),
    );
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Unified multi-source ingest into library' })
  @ApiEnvelopeResponse(IngestionResultResponseDto, {
    status: HttpStatus.ACCEPTED,
  })
  async ingestUnified(
    @CurrentUser('id') userId: string,
    @Headers('idempotency-key') idempotencyKeyHeader: string | undefined,
    @Body() dto: UnifiedIngestionDto,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const effectiveIdempotencyKey = idempotencyKeyHeader || dto.idempotencyKey;
    const effectiveProjectId =
      this.validateProjectId(paramProjectId) ||
      this.validateProjectId(queryProjectId) ||
      this.validateProjectId(dto.spaceId);

    return this.ingestionService.ingestUnifiedDto({
      dto,
      userId,
      projectId: effectiveProjectId,
      idempotencyKey: effectiveIdempotencyKey,
    });
  }

  @Post('capture-url')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({
    summary: 'Capture and extract metadata from URL for library',
  })
  @ApiEnvelopeResponse(CapturedUrlResponseDto, { status: HttpStatus.CREATED })
  async captureUrl(
    @CurrentUser('id') userId: string,
    @Body() dto: CaptureUrlDto,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    return this.urlCaptureService.captureUrl(dto.url, {
      projectId:
        this.validateProjectId(paramProjectId) ||
        this.validateProjectId(queryProjectId),
      userId,
    });
  }

  @Post('confirm-url')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({ summary: 'Confirm captured URL into library' })
  @ApiEnvelopeResponse(LibraryItemResponseDto, { status: HttpStatus.CREATED })
  async confirmUrl(
    @CurrentUser('id') userId: string,
    @Body() dto: ConfirmCapturedUrlDto,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const effectiveSpaceId =
      this.validateProjectId(paramProjectId) ||
      this.validateProjectId(queryProjectId) ||
      this.validateProjectId(dto.spaceId) ||
      undefined;

    return this.urlCaptureService.confirmCapturedUrl(
      effectiveSpaceId,
      userId,
      dto,
    );
  }

  @Get('runs/:id/explain')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get ingestion run explain trace' })
  @ApiEnvelopeResponse(IngestionRunSnapshotResponseDto)
  async getExplain(
    @CurrentUser('id') userId: string,
    @Param('id') runId: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunStatus(
      userId,
      runId,
      this.validateProjectId(paramProjectId || queryProjectId),
    );
  }

  @Post('fetch-feed')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({
    summary:
      'Fetch and parse an external RSS/Atom journal or arXiv feed with DB caching & ETag support',
  })
  @ApiEnvelopeResponse(ParsedFeedResponseDto, { status: HttpStatus.CREATED })
  async fetchFeed(
    @Body() dto: FetchAcademicFeedDto,
    @CurrentUser() user?: { id?: string; userId?: string },
  ) {
    const userId = user?.id || user?.userId;
    if (this.feedRetrievalService) {
      return this.feedRetrievalService.fetchAcademicFeed(
        dto.url,
        dto.forceRefresh,
        userId,
      );
    }
    return this.urlCaptureService.fetchAcademicFeed(
      dto.url,
      dto.forceRefresh,
      userId,
    );
  }
}
