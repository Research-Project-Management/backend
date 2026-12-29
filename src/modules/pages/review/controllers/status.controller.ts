import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import {
  ReviewOverviewResponseDto,
  ReviewStatusResponseDto,
} from '../dto/review-response.dto';
import { ApiEnvelopeResponse, AuthenticatedRequest } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  CurrentRole,
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
  Role,
} from '@/modules/identity/authz';
import { UpdateReviewStatusDto } from '../dto/status.dto';
import { ReviewStatusService } from '../services/status.service';

@ApiTags('Pages - Review & Comments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_COMMENT)
export class ReviewStatusController {
  constructor(private readonly statusService: ReviewStatusService) {}

  @Get('spaces/:spaceId/pages/review-overview')
  @ApiEnvelopeResponse(ReviewOverviewResponseDto)
  async getOverview(
    @Param('spaceId') spaceId?: string,
    @Param('pageId') pageId?: string,
    @Query('pageId') queryPageId?: string,
    @Req() req?: AuthenticatedRequest,
    @ResolvedSpace() authSpace?: string | { id: string } | null,
  ) {
    const reqPageId = (req as { resolvedPageId?: string } | undefined)
      ?.resolvedPageId;
    return this.statusService.getOverview(
      pageId || spaceId || '',
      queryPageId || pageId || reqPageId,
      authSpace,
    );
  }

  @Get('spaces/:spaceId/pages/docs/:docId/review-status')
  @ApiEnvelopeResponse(ReviewStatusResponseDto)
  async getStatus(
    @Param('docId') docId: string,
    @ResolvedSpace() authSpace?: string | { id: string } | null,
  ) {
    return this.statusService.getStatus(docId, undefined, authSpace);
  }

  @Post('spaces/:spaceId/pages/docs/:docId/review-status')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(ReviewStatusResponseDto)
  async updateStatus(
    @Param('docId') docId: string,
    @Body() body: UpdateReviewStatusDto,
    @ResolvedSpace() authSpace: string | { id: string } | null,
    @CurrentRole() currentRole: Role,
    @CurrentUser('id') userId?: string,
  ) {
    return this.statusService.updateStatus(
      docId,
      body,
      authSpace,
      currentRole,
      undefined,
      userId,
    );
  }
}
