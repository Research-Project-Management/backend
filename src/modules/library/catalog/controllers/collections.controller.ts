import {
  Controller,
  Get,
  Post,
  Put,
  Patch,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
  ParseEnumPipe,
  BadRequestException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CollectionsService } from '@/modules/library/catalog/services/collections.service';
import {
  CreateCollectionDto,
  UpdateCollectionDto,
  MoveItemsDto,
  ReorderCollectionsDto,
  AssignItemsToCollectionDto,
  BulkDetachItemsDto,
  CopyCollectionDto,
} from '@/modules/library/catalog/dto/collections.dto';
import {
  CollectionListResponseDto,
  CollectionMutationCountResponseDto,
  CollectionTreeResponseDto,
  CopyCollectionResponseDto,
  LibraryTagSuccessResponseDto,
  MoveCollectionItemsResponseDto,
  ReorderCollectionsResponseDto,
  SingleCollectionResponseDto,
} from '@/modules/library/catalog/dto/notes-tags-collections-response.dto';
import { CollectionDeleteStrategy } from '@/modules/library/catalog/types/catalog.types';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { normalizeProjectSpaceId } from '@/modules/library/core';

@ApiTags('Library Collections')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library/collections')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class CollectionsController {
  constructor(protected readonly collectionsService: CollectionsService) {}

  @Get()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary: 'List all collections in personal or project scope',
  })
  @ApiEnvelopeResponse(CollectionListResponseDto)
  async getCollections(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.getCollections(userId, projectId);
  }

  @Get('tree')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get collection tree in personal or project scope' })
  @ApiEnvelopeResponse(CollectionTreeResponseDto)
  async getCollectionTree(
    @CurrentUser('id') userId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.getCollectionTree(userId, projectId);
  }

  @Patch('reorder')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Reorder collections' })
  @ApiEnvelopeResponse(ReorderCollectionsResponseDto)
  async reorderCollections(
    @CurrentUser('id') userId: string,
    @Body() dto: ReorderCollectionsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    const rawEntries = dto?.collections ?? dto?.items;
    if (!Array.isArray(rawEntries)) {
      throw new BadRequestException(
        'Either collections or items array is required for reordering',
      );
    }
    const normalizedEntries = rawEntries.map((entry, idx) => ({
      id: entry.id,
      parentId: entry.parentId,
      orderIndex: entry.orderIndex ?? entry.sortOrder ?? idx,
    }));
    return this.collectionsService.reorderCollections(
      userId,
      normalizedEntries,
      projectId,
    );
  }

  @Post()
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({ summary: 'Create collection' })
  @ApiEnvelopeResponse(SingleCollectionResponseDto, {
    status: HttpStatus.CREATED,
  })
  async createCollection(
    @CurrentUser('id') userId: string,
    @Body() dto: CreateCollectionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    return this.collectionsService.createCollection(userId, dto, projectId);
  }

  @Get(':collectionId')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({ summary: 'Get collection by ID' })
  @ApiEnvelopeResponse(SingleCollectionResponseDto)
  async getCollectionById(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.getCollectionById(
      userId,
      collectionId,
      projectId,
    );
  }

  @Put(':collectionId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Update collection' })
  @ApiEnvelopeResponse(SingleCollectionResponseDto)
  async updateCollection(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Body() dto: UpdateCollectionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.updateCollection(
      userId,
      collectionId,
      dto,
      projectId,
    );
  }

  @Delete(':collectionId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Delete collection' })
  @ApiEnvelopeResponse(LibraryTagSuccessResponseDto)
  async deleteCollection(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Query(
      'strategy',
      new ParseEnumPipe(CollectionDeleteStrategy, { optional: true }),
    )
    strategy?: CollectionDeleteStrategy,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.deleteCollection(
      userId,
      collectionId,
      strategy,
      projectId,
    );
  }

  @Post(':collectionId/move-items')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Move items to collection' })
  @ApiEnvelopeResponse(MoveCollectionItemsResponseDto)
  async moveItems(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Body() dto: MoveItemsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.moveItems(
      userId,
      collectionId,
      dto.itemIds || [],
      projectId,
      dto.sourceCollectionId,
    );
  }

  @Post(':collectionId/items')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Assign items to collection' })
  @ApiEnvelopeResponse(CollectionMutationCountResponseDto)
  async assignItemsToCollection(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Body() dto: AssignItemsToCollectionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.assignItemsToCollection(
      userId,
      collectionId,
      dto,
      projectId,
    );
  }

  @Delete(':collectionId/items/:itemId')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Detach item from collection' })
  @ApiEnvelopeResponse(LibraryTagSuccessResponseDto)
  async detachItemFromCollection(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Param('itemId') itemId: string,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.detachItemFromCollection(
      userId,
      collectionId,
      itemId,
      projectId,
    );
  }

  @Post(':collectionId/items/bulk-detach')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @ApiOperation({ summary: 'Detach multiple items from collection in batch' })
  @ApiEnvelopeResponse(CollectionMutationCountResponseDto, {
    status: HttpStatus.CREATED,
  })
  async bulkDetachItems(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Body() dto: BulkDetachItemsDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(paramProjectId || queryProjectId);
    return this.collectionsService.detachItemsFromCollection(
      userId,
      collectionId,
      dto?.itemIds || [],
      projectId,
    );
  }

  @Post(':collectionId/copy')
  @RequirePermission(Permission.LIBRARY_UPDATE)
  @HttpCode(HttpStatus.CREATED)
  @ApiOperation({
    summary: 'Atomically duplicate collection subtree and item memberships',
  })
  @ApiEnvelopeResponse(CopyCollectionResponseDto, {
    status: HttpStatus.CREATED,
  })
  async copyCollection(
    @CurrentUser('id') userId: string,
    @Param('collectionId') collectionId: string,
    @Body() dto?: CopyCollectionDto,
    @Query('spaceId') queryProjectId?: string,
    @Param('spaceId') paramProjectId?: string,
  ) {
    const projectId = normalizeProjectSpaceId(
      paramProjectId || queryProjectId || dto?.spaceId,
    );
    return this.collectionsService.copyCollection(
      userId,
      collectionId,
      dto,
      projectId,
    );
  }
}
