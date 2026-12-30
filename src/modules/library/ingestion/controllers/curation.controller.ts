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
  ForbiddenException,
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
  CurrentAuthz,
  Permission,
  RequirePermission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import type { AuthzContext } from '@/modules/identity/authz';
import {
  MergeDuplicatesDto,
  BatchMergeDuplicatesDto,
  DismissDuplicatesDto,
  UpdateReviewCaseStatusDto,
} from '@/modules/library/ingestion/dto/curation.dto';
import { IngestionService } from '@/modules/library/ingestion/services/ingestion.service';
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

  private projectScope(
    spaceId: string,
    authz: AuthzContext | null,
  ): string | undefined {
    if (!authz || authz.spaceId !== spaceId) {
      throw new ForbiddenException('Canonical space context is required');
    }
    return authz.isPersonalSpace ? undefined : spaceId;
  }

  @Get('duplicates')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Detect potential duplicate library items' })
  @ApiEnvelopeResponse(DuplicateClusterResponseDto, { isArray: true })
  async getDuplicates(
    @CurrentUser('id') userId: string,
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.duplicateDetector.detectDuplicates(
      userId,
      this.projectScope(spaceId, authz),
    );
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.duplicateMerger.mergeDuplicates(
      userId,
      dto,
      this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.duplicateMerger.mergeDuplicatesBatch(
      userId,
      dto?.merges || [],
      this.projectScope(spaceId, authz),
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.duplicateDetector.dismissDuplicates(
      userId,
      dto.itemIds,
      this.projectScope(spaceId, authz),
    );
  }

  @Get('quality')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Audit library bibliographic metadata quality' })
  @ApiEnvelopeResponse(QualityAuditResponseDto)
  async getQualityAudit(
    @CurrentUser('id') userId: string,
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.qualityService.getQualityAudit(
      userId,
      this.projectScope(spaceId, authz),
    );
  }

  @Get('review-cases')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List ingestion review cases in space' })
  @ApiEnvelopeResponse(IngestionReviewCaseResponseDto, { isArray: true })
  async getReviewCases(
    @CurrentUser('id') userId: string,
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
    @Query('status') status?: string,
    @Query('limit') limit?: string,
  ) {
    if (!this.ingestionService) {
      return [];
    }
    const parsedLimit = limit ? Number(limit) : undefined;
    return this.ingestionService.findReviewCases(
      { userId, projectId: this.projectScope(spaceId, authz) },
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
    @ResolvedSpace() spaceId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    if (!this.ingestionService) {
      return null;
    }
    return this.ingestionService.updateReviewCaseStatus(
      { userId, projectId: this.projectScope(spaceId, authz) },
      id,
      dto.status,
    );
  }
}
