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
  SuggestionBatchResolveResponseDto,
  SuggestionCreateResponseDto,
  SuggestionListResponseDto,
  SuggestionResolveResponseDto,
} from '../dto/review-response.dto';
import { ApiEnvelopeResponse, AuthenticatedRequest } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { BatchResolveDto, CreateSuggestionDto } from '../dto/review.dto';
import { SuggestionsService } from '../services/suggestions.service';

@ApiTags('Pages - Review & Comments')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/pages/spaces/:spaceId/docs/:docId/suggestions')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_COMMENT)
export class SuggestionsController {
  constructor(private readonly suggestionsService: SuggestionsService) {}

  @Get()
  @ApiEnvelopeResponse(SuggestionListResponseDto)
  async list(
    @Param('docId') docId: string,
    @Query('status') status?: 'pending' | 'accepted' | 'rejected',
    @ResolvedSpace() authSpace?: string | { id: string } | null,
  ) {
    return this.suggestionsService.list(docId, status, undefined, authSpace);
  }

  @Post()
  @RequirePermission(Permission.DOCUMENT_COMMENT)
  @HttpCode(HttpStatus.CREATED)
  @ApiEnvelopeResponse(SuggestionCreateResponseDto, {
    status: HttpStatus.CREATED,
  })
  async create(
    @Param('docId') docId: string,
    @Body() body: CreateSuggestionDto,
    @Req() req: AuthenticatedRequest,
    @ResolvedSpace() authSpace?: string | { id: string } | null,
  ) {
    return this.suggestionsService.create(
      docId,
      body,
      req,
      undefined,
      authSpace,
    );
  }

  @Post(':suggestionId/accept')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(SuggestionResolveResponseDto)
  async accept(
    @Param('docId') docId: string,
    @Param('suggestionId') suggestionId: string,
    @ResolvedSpace() authSpace?: string | { id: string } | null,
    @CurrentUser('id') userId?: string,
  ) {
    return this.suggestionsService.accept(
      docId,
      suggestionId,
      undefined,
      authSpace,
      userId,
    );
  }

  @Post(':suggestionId/reject')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(SuggestionResolveResponseDto)
  async reject(
    @Param('docId') docId: string,
    @Param('suggestionId') suggestionId: string,
    @ResolvedSpace() authSpace?: string | { id: string } | null,
    @CurrentUser('id') userId?: string,
  ) {
    return this.suggestionsService.reject(
      docId,
      suggestionId,
      undefined,
      authSpace,
      userId,
    );
  }

  @Post('batch-resolve')
  @RequirePermission(Permission.DOCUMENT_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiEnvelopeResponse(SuggestionBatchResolveResponseDto)
  async batchResolve(
    @Param('docId') docId: string,
    @Body() body: BatchResolveDto,
    @ResolvedSpace() authSpace: string | { id: string } | null,
    @Req() req?: AuthenticatedRequest,
  ) {
    const isAccept = body.action === 'accept' || body.action === 'accept_all';
    const { resolvedCount, skippedIds } =
      await this.suggestionsService.batchResolve(
        docId,
        authSpace,
        isAccept,
        body.suggestionIds,
        req?.user?.id || req?.user?.sub || null,
      );
    return {
      ok: true,
      action: body.action,
      resolvedCount,
      skippedIds,
      acceptedCount: isAccept ? resolvedCount : 0,
      rejectedCount: isAccept ? 0 : resolvedCount,
    };
  }
}
