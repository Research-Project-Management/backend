import {
  Controller,
  Get,
  Param,
  Query,
  Req,
  UseGuards,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiOkResponse,
} from '@nestjs/swagger';
import { IsBoolean, IsOptional } from 'class-validator';
import { Transform } from 'class-transformer';
import { ApiEnvelopeResponse, BypassEnvelope } from '@/core';
import {
  LibraryBootstrapEnvelopeDto,
  ReaderBootstrapResponseDto,
} from '@/modules/library/catalog/dto/catalog-meta-response.dto';
import { LibraryScopeAccessResponseDto } from '@/modules/library/catalog/dto/library-item-response.dto';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import {
  normalizeSpaceId,
  resolveProjectSpaceId,
  isUuid,
} from '@/modules/library/core';
import { isRecord } from '@/modules/library/core/domain/type-guards.domain';
import { CursorPaginationQueryDto } from '@/modules/library/catalog/dto/items.dto';
import { transformOptionalBoolean } from '@/modules/library/catalog/dto/item-query.dto';
import { ItemQueryService } from '@/modules/library/catalog/services/item-query.service';
import { LibraryBootstrapService } from '@/modules/library/catalog/services/bootstrap.service';
import { ReaderBootstrapService } from '@/modules/library/catalog/services/reader-bootstrap.service';

export interface RequestWithAccessHint {
  role?: string;
  projectMember?: {
    role?: string;
    permissionOverrides?: Record<string, boolean> | null;
    effectivePermissions?: readonly string[];
  };
  accessContext?: {
    role?: string;
    permissionOverrides?: Record<string, boolean> | null;
    effectivePermissions?: readonly string[];
  };
  permissions?: readonly string[];
}

export class ItemsListQuery extends CursorPaginationQueryDto {}

export class BootstrapQueryDto extends ItemsListQuery {
  @IsOptional()
  @Transform(
    ({ obj, key, value }: { obj?: unknown; key?: string; value: unknown }) => {
      const raw = isRecord(obj) && key && key in obj ? obj[key] : value;
      return transformOptionalBoolean(raw, true);
    },
  )
  @IsBoolean()
  includeItems?: boolean = true;
}

export function extractRequestAccessHint(req?: RequestWithAccessHint) {
  if (!req) return undefined;
  const ctx = req.accessContext || req.projectMember;
  return {
    role: ctx?.role || req.role,
    permissionOverrides: ctx?.permissionOverrides,
    effectivePermissions: ctx?.effectivePermissions || req.permissions,
  };
}

export function buildGetItemsOptions(
  query?: ItemsListQuery,
  projectId?: string | null,
) {
  const effectiveProjectId = normalizeSpaceId(projectId ?? query?.spaceId);
  const effectiveOrderBy = query?.orderBy ?? query?.sortBy;
  const effectiveOrderDirection = query?.orderDirection ?? query?.sortOrder;
  const effectiveFromYear = query?.fromYear ?? query?.year;
  const effectiveToYear = query?.toYear ?? query?.year;
  const effectiveTag =
    query?.tag ??
    (Array.isArray(query?.tags) && query.tags.length > 0
      ? query.tags.join(',')
      : undefined);
  const effectiveHasFile = query?.hasFile ?? query?.hasPdf;
  const effectiveOnlyFlagged = query?.onlyFlagged ?? query?.isStarred;
  const effectiveView = query?.view ?? (query?.unfiled ? 'unfiled' : undefined);
  const effectiveReadStatus =
    query?.readStatus ??
    (query?.isRead === true
      ? 'completed'
      : query?.isRead === false
        ? 'unread'
        : undefined);

  return {
    view: effectiveView,
    collectionId: query?.collectionId,
    tagId: query?.tagId,
    search: query?.search,
    ...(query?.searchMode !== undefined
      ? { searchMode: query.searchMode }
      : {}),
    cursor: query?.cursor,
    limit: query?.limit,
    projectId: effectiveProjectId,
    ...(query?.page !== undefined ? { page: query.page } : {}),
    ...(effectiveOrderBy !== undefined ? { orderBy: effectiveOrderBy } : {}),
    ...(effectiveOrderDirection !== undefined
      ? { orderDirection: effectiveOrderDirection }
      : {}),
    ...(query?.itemType !== undefined ? { itemType: query.itemType } : {}),
    ...(query?.type !== undefined ? { type: query.type } : {}),
    ...(effectiveFromYear !== undefined ? { fromYear: effectiveFromYear } : {}),
    ...(effectiveToYear !== undefined ? { toYear: effectiveToYear } : {}),
    ...(effectiveReadStatus !== undefined
      ? { readStatus: effectiveReadStatus }
      : {}),
    ...(effectiveHasFile !== undefined ? { hasFile: effectiveHasFile } : {}),
    ...(query?.hasNotes !== undefined ? { hasNotes: query.hasNotes } : {}),
    ...(effectiveOnlyFlagged !== undefined
      ? { onlyFlagged: effectiveOnlyFlagged }
      : {}),
    ...(query?.isRetracted !== undefined
      ? { isRetracted: query.isRetracted }
      : {}),
    ...(query?.ids !== undefined ? { ids: query.ids } : {}),
    ...(effectiveTag !== undefined ? { tag: effectiveTag } : {}),
    ...(query?.collectionIds !== undefined
      ? { collectionIds: query.collectionIds }
      : {}),
    ...(query?.includeSubcollections !== undefined
      ? { includeSubcollections: query.includeSubcollections }
      : {}),
    ...(query?.recursive !== undefined ? { recursive: query.recursive } : {}),
    ...(query?.fields !== undefined ? { fields: query.fields } : {}),
    ...(query?.checkInProjectId
      ? { checkInProjectId: normalizeSpaceId(query.checkInProjectId) }
      : {}),
  };
}

@ApiTags('Library Workspace')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId/library')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class LibraryWorkspaceController {
  constructor(
    private readonly queryService: ItemQueryService,
    @Optional() private readonly bootstrapService?: LibraryBootstrapService,
    @Optional()
    private readonly readerBootstrapService?: ReaderBootstrapService,
  ) {}

  private extractAccessHint(req?: RequestWithAccessHint) {
    return extractRequestAccessHint(req);
  }

  @Get('bootstrap')
  @BypassEnvelope()
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary:
      'Consolidated single-request workspace bootstrap for personal or project library',
  })
  @ApiOkResponse({ type: LibraryBootstrapEnvelopeDto })
  async getLibraryBootstrap(
    @CurrentUser('id') userId: string,
    @Query() query?: BootstrapQueryDto,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
    @Req() req?: RequestWithAccessHint,
  ) {
    const projectId = resolveProjectSpaceId(
      paramProjectId || queryProjectId || query?.spaceId,
      userId,
    );
    const includeItems = query?.includeItems !== false;
    const baseOptions = buildGetItemsOptions(query, projectId);

    const bootstrapResult = await this.bootstrapService?.getBootstrap(
      userId,
      {
        ...baseOptions,
        includeItems,
      },
      this.extractAccessHint(req),
    );
    return {
      success: true,
      data: bootstrapResult ?? null,
      timestamp: new Date().toISOString(),
    };
  }

  @Get('items/:id/reader-bootstrap')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary:
      'Consolidated single-request document reader bootstrap for personal or project library item',
  })
  @ApiEnvelopeResponse(ReaderBootstrapResponseDto)
  async getReaderBootstrap(
    @Param('id') id: string,
    @CurrentUser('id') userId: string,
    @Query('attachmentId') attachmentId?: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
    @Req() req?: RequestWithAccessHint,
  ) {
    if (!isUuid(id)) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    const projectId = resolveProjectSpaceId(
      paramProjectId || queryProjectId,
      userId,
    );
    const result = await this.readerBootstrapService?.getReaderBootstrap(
      userId,
      id,
      { projectId, attachmentId },
      this.extractAccessHint(req),
    );
    if (!result) {
      throw new NotFoundException(`Item ${id} not found in library`);
    }
    return result;
  }

  @Get('permissions')
  @RequirePermission(Permission.LIBRARY_READ)
  @ApiOperation({
    summary:
      'Get authoritative library permissions for personal or project scope',
  })
  @ApiEnvelopeResponse(LibraryScopeAccessResponseDto)
  async getLibraryPermissions(
    @CurrentUser('id') userId: string,
    @Param('spaceId') paramProjectId?: string,
    @Query('spaceId') queryProjectId?: string,
    @Req() req?: RequestWithAccessHint,
  ) {
    const projectId = resolveProjectSpaceId(
      paramProjectId || queryProjectId,
      userId,
    );
    return this.queryService.getPermissions(
      userId,
      projectId,
      this.extractAccessHint(req),
    );
  }
}
