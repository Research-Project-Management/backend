import {
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  UseGuards,
  Optional,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  DuplicateClusterResponseDto,
  MergeDuplicatesResponseDto,
  BatchMergeDuplicatesResponseDto,
  DismissDuplicatesResponseDto,
  QualityAuditResponseDto,
  IngestionReviewCaseResponseDto,
} from '@/modules/library/ingestion/dto/curation-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  MergeDuplicatesDto,
  BatchMergeDuplicatesDto,
  DismissDuplicatesDto,
  UpdateReviewCaseStatusDto,
} from '@/modules/library/ingestion/dto/curation.dto';
import { IngestionService } from '@/modules/library/ingestion/services/ingestion.service';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import { DuplicateDetectorService } from '@/modules/library/ingestion/services/duplicate-detector.service';
import { DuplicateMergerService } from '@/modules/library/ingestion/services/duplicate-merger.service';
import { QualityService } from '@/modules/library/ingestion/services/ingestion-verifier.service';

@ApiTags('Library Curation')
@ApiBearerAuth()
@Controller('api/v1/spaces/:spaceId/library/curation')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class CurationController {
  constructor(
    private readonly duplicateDetector: DuplicateDetectorService,
    private readonly duplicateMerger: DuplicateMergerService,
    private readonly qualityService: QualityService,
    @Optional() private readonly ingestionService?: IngestionService,
  ) {}

  @Get('duplicates')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Detect potential duplicate library items' })
  @ApiEnvelopeResponse(DuplicateClusterResponseDto, { isArray: true })
  async getDuplicates(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.duplicateDetector.detectDuplicates(userId, effectiveProjectId);
  }

  @Post('merge')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Merge duplicate library items into a primary item',
  })
  @ApiEnvelopeResponse(MergeDuplicatesResponseDto, {
    status: HttpStatus.CREATED,
  })
  async mergeDuplicates(
    @CurrentUser('id') userId: string,
    @Body() dto: MergeDuplicatesDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = paramProjectId || queryProjectId || dto.spaceId;
    return this.duplicateMerger.mergeDuplicates(
      userId,
      dto,
      effectiveProjectId,
    );
  }

  @Post('merge-batch')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Batch merge multiple duplicate clusters' })
  @ApiEnvelopeResponse(BatchMergeDuplicatesResponseDto, {
    status: HttpStatus.CREATED,
  })
  async mergeDuplicatesBatch(
    @CurrentUser('id') userId: string,
    @Body() dto: BatchMergeDuplicatesDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = paramProjectId || queryProjectId || dto?.spaceId;
    return this.duplicateMerger.mergeDuplicatesBatch(
      userId,
      dto?.merges || [],
      effectiveProjectId,
    );
  }

  @Post('duplicates/dismiss')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Dismiss false-positive duplicate cluster pairs' })
  @ApiEnvelopeResponse(DismissDuplicatesResponseDto, {
    status: HttpStatus.CREATED,
  })
  async dismissDuplicates(
    @CurrentUser('id') userId: string,
    @Body() dto: DismissDuplicatesDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = paramProjectId || queryProjectId || dto?.spaceId;
    return this.duplicateDetector.dismissDuplicates(
      userId,
      dto.itemIds,
      effectiveProjectId,
    );
  }

  @Get('quality')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Audit library bibliographic metadata quality' })
  @ApiEnvelopeResponse(QualityAuditResponseDto)
  async getQualityAudit(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    return this.qualityService.getQualityAudit(userId, effectiveProjectId);
  }

  @Get('review-cases')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List ingestion review cases in space' })
  @ApiEnvelopeResponse(IngestionReviewCaseResponseDto, { isArray: true })
  async getReviewCases(
    @CurrentUser('id') userId: string,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!this.ingestionService) {
      return [];
    }
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId,
    );
    const parsedLimit = limit ? Number(limit) : undefined;
    return this.ingestionService.findReviewCases(
      { userId, projectId: effectiveProjectId },
      {
        status,
        limit: Number.isFinite(parsedLimit) ? parsedLimit : undefined,
      },
    );
  }

  @Patch('review-cases/:id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update ingestion review case resolution status' })
  @ApiEnvelopeResponse(IngestionReviewCaseResponseDto)
  async updateReviewCaseStatus(
    @CurrentUser('id') userId: string,
    @Param('id') id: string,
    @Body() dto: UpdateReviewCaseStatusDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!this.ingestionService) {
      return null;
    }
    const effectiveProjectId = paramProjectId || queryProjectId || dto?.spaceId;
    return this.ingestionService.updateReviewCaseStatus(
      { userId, projectId: effectiveProjectId },
      id,
      dto.status,
    );
  }
}
