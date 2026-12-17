import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiNoContentResponse,
} from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import {
  FeedSubscriptionsEnvelopeDataDto,
  FeedSubscriptionEnvelopeDataDto,
  ExportOpmlResponseDto,
  ImportOpmlResponseDto,
  GetFeedItemsResponseDto,
  MarkFeedAllReadResponseDto,
  FeedActionSuccessResponseDto,
} from '@/modules/library/ingestion/dto/feeds-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import {
  SubscribeFeedDto,
  UpdateFeedSubDto,
  MarkItemReadDto,
  MarkAllReadDto,
  ImportOpmlDto,
  FeedItemsQueryDto,
} from '@/modules/library/ingestion/dto/feeds.dto';
import { FeedsService } from '@/modules/library/ingestion/services/feeds.service';

@ApiTags('Library Feeds')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/feeds')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class FeedsController {
  constructor(private readonly feedsService: FeedsService) {}

  private resolveEffectiveSpaceId(
    userId: string,
    paramSpaceId?: string,
    querySpaceId?: string,
  ): string {
    const projectId = normalizeProjectSpaceId(paramSpaceId || querySpaceId);
    return projectId || userId;
  }

  @Get('subscriptions')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get subscribed academic RSS/Atom feeds in space',
  })
  @ApiEnvelopeResponse(FeedSubscriptionsEnvelopeDataDto)
  async getSubscriptions(
    @CurrentUser('id') userId: string,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const subscriptions =
      await this.feedsService.getSubscriptions(effectiveSpaceId);
    return { data: subscriptions };
  }

  @Post('subscriptions')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Subscribe to an academic RSS/Atom feed in space' })
  @ApiEnvelopeResponse(FeedSubscriptionEnvelopeDataDto, {
    status: HttpStatus.CREATED,
  })
  async subscribe(
    @CurrentUser('id') userId: string,
    @Body() dto: SubscribeFeedDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const subscription = await this.feedsService.subscribe(
      effectiveSpaceId,
      userId,
      dto.url,
      dto.customTitle,
      dto.cleanupDays,
      dto.cleanupReadAfter,
      dto.cleanupUnreadAfter,
    );
    return { data: subscription };
  }

  @Patch('subscriptions/:feedId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update feed subscription settings in space' })
  @ApiEnvelopeResponse(FeedSubscriptionEnvelopeDataDto)
  async updateSubscription(
    @CurrentUser('id') userId: string,
    @Param('feedId') feedId: string,
    @Body() dto: UpdateFeedSubDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const subscription = await this.feedsService.updateSubscription(
      effectiveSpaceId,
      feedId,
      dto,
    );
    return { data: subscription };
  }

  @Delete('subscriptions/:feedId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiOperation({ summary: 'Unsubscribe from a feed in space' })
  @ApiNoContentResponse({ description: 'Unsubscribed from feed' })
  async unsubscribe(
    @CurrentUser('id') userId: string,
    @Param('feedId') feedId: string,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    await this.feedsService.unsubscribe(effectiveSpaceId, feedId);
  }

  @Get('opml/export')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({ summary: 'Export subscribed feeds in space as OPML 2.0 XML' })
  @ApiEnvelopeResponse(ExportOpmlResponseDto)
  async exportOpml(
    @CurrentUser('id') userId: string,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const subs = await this.feedsService.getSubscriptions(effectiveSpaceId);
    const opmlXml = await this.feedsService.exportOpml(effectiveSpaceId);
    return {
      data: { opmlXml, count: subs.length },
      opmlXml,
      count: subs.length,
    };
  }

  @Post('opml/import')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Import RSS/Atom feeds from OPML 2.0 XML' })
  @ApiEnvelopeResponse(ImportOpmlResponseDto)
  async importOpml(
    @CurrentUser('id') userId: string,
    @Body() dto: ImportOpmlDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const res = await this.feedsService.importOpml(
      effectiveSpaceId,
      userId,
      dto?.opmlXml || '',
    );
    return { data: res, ...res };
  }

  @Get(':feedId/items')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get items/articles for a subscribed feed' })
  @ApiEnvelopeResponse(GetFeedItemsResponseDto)
  async getFeedItems(
    @CurrentUser('id') userId: string,
    @Param('feedId') feedId: string,
    @Query() query?: FeedItemsQueryDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const items = await this.feedsService.getFeedItems(
      effectiveSpaceId,
      userId,
      feedId,
      {
        readStatus: query?.readStatus,
        limit: query?.limit,
        cursor: query?.cursor,
        page: query?.page,
        search: query?.search,
        forceRefresh: query?.forceRefresh,
      },
    );
    const meta = items.paginationMeta ?? {
      hasNextPage: false,
      nextCursor: null,
      limit: query?.limit ?? 50,
    };
    return {
      data: items,
      meta,
      hasNextPage: meta.hasNextPage,
      nextCursor: meta.nextCursor,
    };
  }

  @Post(':feedId/mark-all-read')
  @RequirePermission(Permission.LIBRARY_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark all items in a subscribed feed as read' })
  @ApiEnvelopeResponse(MarkFeedAllReadResponseDto)
  async markFeedAllRead(
    @CurrentUser('id') userId: string,
    @Param('feedId') feedId: string,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    const res = await this.feedsService.markFeedAllRead(
      effectiveSpaceId,
      userId,
      feedId,
    );
    return { success: true, ...res };
  }

  @Post('items/:itemId/read')
  @RequirePermission(Permission.LIBRARY_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Toggle or set read status for a feed item' })
  @ApiEnvelopeResponse(FeedActionSuccessResponseDto)
  async markItemRead(
    @CurrentUser('id') userId: string,
    @Param('itemId') itemId: string,
    @Body() dto: MarkItemReadDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    await this.feedsService.markItemRead(
      effectiveSpaceId,
      userId,
      itemId,
      dto.isRead ?? true,
    );
    return { success: true };
  }

  @Post('items/mark-all-read')
  @RequirePermission(Permission.LIBRARY_READ)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark multiple feed items as read in bulk' })
  @ApiEnvelopeResponse(FeedActionSuccessResponseDto)
  async markAllRead(
    @CurrentUser('id') userId: string,
    @Body() dto: MarkAllReadDto,
    @Param('spaceId') paramSpaceId?: string,
    @Query('spaceId') querySpaceId?: string,
  ) {
    const effectiveSpaceId = this.resolveEffectiveSpaceId(
      userId,
      paramSpaceId,
      querySpaceId,
    );
    await this.feedsService.markAllRead(
      effectiveSpaceId,
      userId,
      dto.itemIds || [],
    );
    return { success: true };
  }
}
