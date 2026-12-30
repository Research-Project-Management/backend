import {
  Controller,
  Get,
  Post,
  Param,
  Body,
  Headers,
  UseGuards,
  HttpCode,
  HttpStatus,
  BadRequestException,
  ForbiddenException,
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
import { LibraryItemResponseDto } from '@/modules/library/core/dto/library-item-response.dto';
import { isUUID } from 'class-validator';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  CurrentAuthz,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import type { AuthzContext } from '@/modules/identity/authz';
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

  private projectScope(
    spaceId: string,
    authz: AuthzContext | null,
  ): string | undefined {
    if (!authz || authz.spaceId !== spaceId) {
      throw new ForbiddenException('Canonical space context is required');
    }
    return authz.isPersonalSpace ? undefined : spaceId;
  }

  @Post('submit')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: 'Submit item ingestion into library' })
  @ApiParam({
    name: 'spaceId',
    required: true,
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    const effectiveIdempotencyKey = idempotencyKeyHeader || dto.idempotencyKey;

    return this.ingestionService.submitFromDto({
      dto,
      userId,
      projectId: this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunStatus(
      userId,
      runId,
      this.projectScope(spaceId, authz),
    );
  }

  @Get('runs/:runId/progress')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get ingestion run real-time progress' })
  @ApiEnvelopeResponse(IngestionRunProgressResponseDto)
  async getProgress(
    @CurrentUser('id') userId: string,
    @Param('runId') runId: string,
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunProgress(
      userId,
      runId,
      this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.retryRun(
      userId,
      runId,
      this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    const effectiveIdempotencyKey = idempotencyKeyHeader || dto.idempotencyKey;

    return this.ingestionService.ingestUnifiedDto({
      dto,
      userId,
      projectId: this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.urlCaptureService.captureUrl(dto.url, {
      spaceId,
      projectId: this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.urlCaptureService.confirmCapturedUrl(
      this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    if (!isUUID(runId)) {
      throw new BadRequestException('Invalid run ID');
    }
    return this.ingestionService.getRunStatus(
      userId,
      runId,
      this.projectScope(spaceId, authz),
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
