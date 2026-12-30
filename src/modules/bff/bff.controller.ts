/**
 * modules/bff/bff.controller.ts
 * Canonical Web BFF routes (/api/v1/bff/web/*).
 * Uses @BypassEnvelope() so the wire format is directly BffEnvelope<T> ({ data, meta })
 * without redundant TransformInterceptor double-wrapping.
 */

import {
  BadRequestException,
  Controller,
  Get,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { BffEnvelopeResponseDto } from './dto/bff-response.dto';
import { BypassEnvelope } from '@/core/http/decorators/bypass.decorator';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  type AuthzContext,
  CurrentAuthz,
  Permission,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';
import type { EditorBootstrapResponseDto } from '@/modules/pages';
import {
  BffService,
  type BffEnvelope,
  type WebExperimentsBootstrapData,
  type WebSpaceBootstrapData,
  type WebSpaceShellData,
} from './bff.service';

function parseOptionalExperimentsLimit(raw?: string): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const parsed = Number(raw.trim());
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw new BadRequestException(
      'Query param "limit" must be a non-negative integer',
    );
  }
  return parsed;
}

@ApiTags('BFF - Web')
@ApiBearerAuth('JWT-auth')
@BypassEnvelope()
@UseGuards(JwtAuthGuard)
@Controller('api/v1/bff/web')
export class BffController {
  constructor(private readonly bffService: BffService) {}

  @Get('space-shell')
  @ApiOperation({
    summary:
      'Hydrate Web space shell (normalized projects, your-work, chat unread summary)',
  })
  @ApiOkResponse({
    type: BffEnvelopeResponseDto,
    description: 'Hydrated Web space shell payload',
  })
  @ApiQuery({ name: 'refresh', required: false })
  getSpaceShell(
    @CurrentUser('id') userId: string,
    @Query('refresh') refresh?: string,
  ): Promise<BffEnvelope<WebSpaceShellData>> {
    return this.bffService.getSpaceShell(userId, {
      bypassCache: refresh === 'true',
    });
  }

  @Get('spaces/:spaceId/bootstrap')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @RequireProjectSpace()
  @ApiOperation({
    summary: 'Hydrate Web space screen (space overview + shaped chat channels)',
  })
  @ApiOkResponse({
    type: BffEnvelopeResponseDto,
    description: 'Hydrated Web space bootstrap payload',
  })
  @ApiParam({ name: 'spaceId', description: 'Canonical Space UUID' })
  @ApiQuery({ name: 'refresh', required: false })
  getSpaceBootstrap(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @ResolvedSpace() resolvedSpaceId: string | null,
    @Query('refresh') refresh?: string,
  ): Promise<BffEnvelope<WebSpaceBootstrapData>> {
    if (!resolvedSpaceId) {
      throw new BadRequestException(
        'Space bootstrap requires a resolved space',
      );
    }
    return this.bffService.getSpaceBootstrap(spaceId, resolvedSpaceId, userId, {
      bypassCache: refresh === 'true',
    });
  }

  @Get('spaces/:spaceId/experiments-bootstrap')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary:
      'Hydrate Web Experiments screen (groups, default catalog runs page, and facets)',
  })
  @ApiOkResponse({
    type: BffEnvelopeResponseDto,
    description: 'Hydrated Web experiments bootstrap payload',
  })
  @ApiParam({
    name: 'spaceId',
    description: 'Canonical Space UUID',
  })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'refresh', required: false })
  getExperimentsBootstrap(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
    @Query('limit') limit?: string,
    @Query('refresh') refresh?: string,
  ): Promise<BffEnvelope<WebExperimentsBootstrapData>> {
    return this.bffService.getExperimentsBootstrap(spaceId, userId, {
      limit: parseOptionalExperimentsLimit(limit),
      bypassCache: refresh === 'true',
    });
  }

  @Get('spaces/:spaceId/editor-bootstrap')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.DOCUMENT_READ)
  @ApiOperation({
    summary:
      'Hydrate Web LaTeX/Docs editor (tree, active doc, last build metadata)',
  })
  @ApiOkResponse({
    type: BffEnvelopeResponseDto,
    description: 'Hydrated Web editor bootstrap payload',
  })
  @ApiQuery({ name: 'pageId', required: false })
  @ApiQuery({ name: 'fileId', required: false })
  getEditorBootstrap(
    @Req() req: { resolvedPageId?: string },
    @Param('spaceId') spaceId: string,
    @Query('pageId') pageId?: string,
    @Query('fileId') fileId?: string,
    @CurrentUser('id') userId?: string,
    @ResolvedSpace() resolvedSpace?: string | null,
    @CurrentAuthz() authz?: AuthzContext | null,
  ): Promise<BffEnvelope<EditorBootstrapResponseDto>> {
    return this.bffService.getEditorBootstrap({
      pageOrSpaceId: req?.resolvedPageId || pageId || spaceId || '',
      userId: userId || '',
      requestedFileId: fileId,
      authorizedSpaceId: resolvedSpace,
      role: authz?.role ?? null,
    });
  }
}
