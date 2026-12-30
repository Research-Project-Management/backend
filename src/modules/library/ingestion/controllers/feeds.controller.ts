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
  ResolvedSpace,
} from '@/modules/identity/authz';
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

  @Get('subscriptions')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'Get subscribed academic RSS/Atom feeds in space',
  })
  @ApiEnvelopeResponse(FeedSubscriptionsEnvelopeDataDto)
  async getSubscriptions(
    @CurrentUser('id') _userId: string,
    @ResolvedSpace() spaceId: string,
  ) {
    const subscriptions = await this.feedsService.getSubscriptions(spaceId);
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
    @ResolvedSpace() spaceId: string,
  ) {
    const subscription = await this.feedsService.subscribe(
      spaceId,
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
    @CurrentUser('id') _userId: string,
    @Param('feedId') feedId: string,
    @Body() dto: UpdateFeedSubDto,
    @ResolvedSpace() spaceId: string,
  ) {
    const subscription = await this.feedsService.updateSubscription(
      spaceId,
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
    @CurrentUser('id') _userId: string,
    @Param('feedId') feedId: string,
    @ResolvedSpace() spaceId: string,
  ) {
    await this.feedsService.unsubscribe(spaceId, feedId);
  }

  @Get('opml/export')
  @RequirePermission(Permission.LIBRARY_EXPORT)
  @ApiOperation({ summary: 'Export subscribed feeds in space as OPML 2.0 XML' })
  @ApiEnvelopeResponse(ExportOpmlResponseDto)
  async exportOpml(
    @CurrentUser('id') _userId: string,
    @ResolvedSpace() spaceId: string,
  ) {
    const subs = await this.feedsService.getSubscriptions(spaceId);
    const opmlXml = await this.feedsService.exportOpml(spaceId);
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
    @ResolvedSpace() spaceId: string,
  ) {
    const res = await this.feedsService.importOpml(
      spaceId,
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
    @ResolvedSpace() spaceId: string,
    @Query() query?: FeedItemsQueryDto,
  ) {
    const items = await this.feedsService.getFeedItems(
      spaceId,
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
    @ResolvedSpace() spaceId: string,
  ) {
    const res = await this.feedsService.markFeedAllRead(
      spaceId,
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
    @ResolvedSpace() spaceId: string,
  ) {
    await this.feedsService.markItemRead(
      spaceId,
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
    @ResolvedSpace() spaceId: string,
  ) {
    await this.feedsService.markAllRead(spaceId, userId, dto.itemIds || []);
    return { success: true };
  }
}
