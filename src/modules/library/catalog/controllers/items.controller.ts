import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  Query,
  Body,
  Headers,
  Req,
  UseGuards,
  NotFoundException,
  BadRequestException,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
  ApiResponse,
} from '@nestjs/swagger';
import { isUUID } from 'class-validator';
import { ApiEnvelopeResponse, ApiPaginatedResponse } from '@/core';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';
import {
  asRecord,
  isRecord,
} from '@/modules/library/core/domain/type-guards.domain';
import type { UpdateItemData } from '@/modules/library/catalog/types/catalog.types';
import {
  CreateItemDto,
  UpdateItemDto,
  BulkPurgeItemsDto,
  BulkTrashItemsDto,
  BulkRestoreItemsDto,
  ImportItemIdsDto,
} from '@/modules/library/catalog/dto/items.dto';
import {
  LibraryBulkPurgeResponseDto,
  LibraryBulkRestoreResponseDto,
  LibraryBulkTrashResponseDto,
  LibraryDeleteItemResponseDto,
  LibraryImportItemsResponseDto,
  LibraryItemCollectionsEnvelopeDto,
  LibraryItemCountsResponseDto,
  LibraryItemResponseDto,
  LibraryMetadataSourcesResponseDto,
  LibraryPurgeItemResponseDto,
  LibraryRestoreItemEnvelopeDto,
} from '@/modules/library/catalog/dto/library-item-response.dto';
import { ItemService } from '@/modules/library/catalog/services/items.service';
import { ItemQueryService } from '@/modules/library/catalog/services/item-query.service';
import { ItemCurationService } from '@/modules/library/catalog/services/curation.service';
import {
  RequestWithAccessHint,
  ItemsListQuery,
  extractRequestAccessHint,
  buildGetItemsOptions,
} from './workspace.controller';

@ApiTags('Library Items')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/items')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class ItemsController {
  constructor(
    protected readonly itemService: ItemService,
    protected readonly queryService: ItemQueryService,
    protected readonly curationService: ItemCurationService,
  ) {}

  protected extractAccessHint(req?: RequestWithAccessHint) {
    return extractRequestAccessHint(req);
  }

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'List library items' })
  @ApiPaginatedResponse(LibraryItemResponseDto)
  async listItems(
    @CurrentUser('id') userId: string,
    @Query() query?: ItemsListQuery,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || query?.spaceId,
    );

    const listOptions = buildGetItemsOptions(query, projectId);

    const result = await this.queryService.listItems(userId, listOptions);
    return { items: result.items, pagination: result.meta, meta: result.meta };
  }

  @Get('counts')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get summary item counts' })
  @ApiEnvelopeResponse(LibraryItemCountsResponseDto)
  async getCounts(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Req() req?: RequestWithAccessHint,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.queryService.getCounts(
      userId,
      projectId,
      this.extractAccessHint(req),
    );
  }

  @Post('import')
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({ summary: 'Import items from user library into project' })
  @ApiEnvelopeResponse(LibraryImportItemsResponseDto, {
    status: HttpStatus.CREATED,
  })
  async importItems(
    @CurrentUser('id') userId: string,
    @Param('spaceId') paramProjectId: string,
    @Body() body: ImportItemIdsDto,
    @Query('spaceId') queryProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    if (!projectId) {
      throw new BadRequestException(
        'Project ID is required in URL parameter to import items',
      );
    }
    if (
      !Array.isArray(body?.itemIds) ||
      body.itemIds.length === 0 ||
      body.itemIds.length > 100
    ) {
      throw new BadRequestException(
        'itemIds must be a non-empty array of at most 100 IDs',
      );
    }
    return this.curationService.importItemsToProject(
      userId,
      projectId,
      body.itemIds,
    );
  }

  @Get(':id')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get a library item by ID' })
  @ApiEnvelopeResponse(LibraryItemResponseDto)
  async getItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const item = await this.queryService.getItem(userId, id, projectId);
    if (!item) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    return item;
  }

  @Get(':id/collections')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get collections containing this item' })
  @ApiOkResponse({ type: LibraryItemCollectionsEnvelopeDto })
  async getItemCollections(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const item = await this.itemService.getItem(userId, id, projectId);
    if (!item) {
      throw new NotFoundException(`Item with ID ${id} not found`);
    }
    const rawItem = asRecord(item);
    const collectionItems = Array.isArray(rawItem.collectionItems)
      ? rawItem.collectionItems
      : [];
    const collections = collectionItems
      .map((ci) => (isRecord(ci) ? ci.collection : undefined))
      .filter(Boolean);
    return {
      success: true,
      count: collections.length,
      collections,
      data: collections,
    };
  }

  @Get(':id/metadata-sources')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get raw provenance metadata sources for an item' })
  @ApiEnvelopeResponse(LibraryMetadataSourcesResponseDto)
  async getMetadataSources(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.curationService.getMetadataSources(userId, id, projectId);
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPLOAD)
  @ApiOperation({ summary: 'Create a new library item' })
  @ApiEnvelopeResponse(LibraryItemResponseDto, { status: HttpStatus.CREATED })
  async createItem(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId: string | undefined,
    @Body() body: CreateItemDto,
    @Headers('x-idempotency-key') idempotencyKey?: string,
    @Headers('x-correlation-id') correlationId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const effectiveProjectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || body?.spaceId,
    );
    return this.itemService.createItem(
      userId,
      { ...asRecord(body), title: body.title },
      {
        projectId: effectiveProjectId,
        source: 'manual',
        idempotencyKey,
        correlationId,
      },
      effectiveProjectId,
    );
  }

  @Patch(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update a library item' })
  @ApiEnvelopeResponse(LibraryItemResponseDto)
  async updateItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch: string | undefined,
    @Body() body: UpdateItemDto | undefined,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);

    const parsedHeaderVersion = ifMatch
      ? parseInt(ifMatch.replace(/["']/g, ''), 10)
      : undefined;
    const expectedVersion =
      body?.expectedVersion !== undefined
        ? body.expectedVersion
        : parsedHeaderVersion !== undefined && !isNaN(parsedHeaderVersion)
          ? parsedHeaderVersion
          : undefined;
    if (
      expectedVersion !== undefined &&
      (isNaN(expectedVersion) || expectedVersion < 0)
    ) {
      throw new BadRequestException('Invalid expectedVersion specified');
    }
    const updateData: UpdateItemData = body ? { ...asRecord(body) } : {};
    Reflect.deleteProperty(updateData, 'expectedVersion');
    return this.itemService.updateItem(
      userId,
      id,
      expectedVersion,
      updateData,
      undefined,
      projectId,
    );
  }

  @Delete('trash')
  @RequirePermission(Permission.LIBRARY_DELETE)
  @ApiOperation({ summary: 'Permanently empty all trashed items in scope' })
  @ApiEnvelopeResponse(LibraryBulkPurgeResponseDto)
  async emptyTrash(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.itemService.emptyTrash(userId, projectId);
  }

  @Delete(':id')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete a library item (soft delete)' })
  @ApiEnvelopeResponse(LibraryDeleteItemResponseDto)
  async deleteItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Headers('if-match') ifMatch?: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new NotFoundException('Invalid item ID format');
    }
    const expectedVersion = ifMatch
      ? parseInt(ifMatch.replace(/["']/g, ''), 10)
      : undefined;
    if (
      expectedVersion !== undefined &&
      (Number.isNaN(expectedVersion) || expectedVersion < 0)
    ) {
      throw new BadRequestException('Invalid expectedVersion');
    }
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);

    const deleted = await this.itemService.deleteItem(
      userId,
      id,
      expectedVersion,
      undefined,
      projectId,
    );
    return { success: true, deleted, id };
  }

  @Post(':id/restore')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Restore a deleted item' })
  @ApiResponse({
    status: HttpStatus.CREATED,
    type: LibraryRestoreItemEnvelopeDto,
  })
  async restoreItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('expectedVersion') expectedVersionQuery?: string,
    @Headers('if-match') ifMatch?: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new NotFoundException(`Trashed item ${id} not found`);
    }
    const expectedVersion =
      expectedVersionQuery !== undefined
        ? parseInt(expectedVersionQuery, 10)
        : ifMatch
          ? parseInt(ifMatch.replace(/["']/g, ''), 10)
          : undefined;
    if (
      expectedVersion !== undefined &&
      (Number.isNaN(expectedVersion) || expectedVersion < 0)
    ) {
      throw new BadRequestException('Invalid expectedVersion');
    }
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);

    const restored = await this.itemService.restoreItem(
      userId,
      id,
      expectedVersion,
      projectId,
    );
    return { success: true, data: restored, item: restored };
  }

  @Delete(':id/purge')
  @RequirePermission(Permission.LIBRARY_DELETE)
  @ApiOperation({ summary: 'Permanently purge a deleted item' })
  @ApiEnvelopeResponse(LibraryPurgeItemResponseDto)
  async purgeItem(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    if (!isUUID(id)) {
      throw new NotFoundException(`Item ${id} not found`);
    }
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const purged = await this.itemService.purgeItem(userId, id, projectId);
    return { success: true, purged, id };
  }

  @Post('bulk-purge')
  @RequirePermission(Permission.LIBRARY_DELETE)
  @ApiOperation({
    summary: 'Permanently purge multiple deleted items in batch',
  })
  @ApiEnvelopeResponse(LibraryBulkPurgeResponseDto, {
    status: HttpStatus.CREATED,
  })
  async bulkPurgeItems(
    @CurrentUser('id') userId: string,
    @Body() body: BulkPurgeItemsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.itemService.bulkPurge(userId, body?.itemIds || [], projectId);
  }

  @Post('bulk-trash')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Move multiple library items to trash in batch' })
  @ApiEnvelopeResponse(LibraryBulkTrashResponseDto, {
    status: HttpStatus.CREATED,
  })
  async bulkTrashItems(
    @CurrentUser('id') userId: string,
    @Body() body: BulkTrashItemsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.itemService.bulkTrash(userId, body?.itemIds || [], projectId);
  }

  @Post('bulk-restore')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({
    summary: 'Restore multiple library items from trash in batch',
  })
  @ApiEnvelopeResponse(LibraryBulkRestoreResponseDto, {
    status: HttpStatus.CREATED,
  })
  async bulkRestoreItems(
    @CurrentUser('id') userId: string,
    @Body() body: BulkRestoreItemsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.itemService.bulkRestore(userId, body?.itemIds || [], projectId);
  }
}
