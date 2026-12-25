/**
 * modules/pages/docstore/controllers/presence.controller.ts
 * Domain-focused controller exposing active collaborator presence snapshots
 * for internal AI context hydration (primary realtime transport is Socket.IO /pages).
 */

import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  RequirePermission,
  Permission,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { ApiEnvelopeResponse, AuthenticatedRequest } from '@/core';
import { resolvePageControllerCoordinates } from '@/modules/pages/core';
import { PresenceResponseDto } from '../dto/presence-response.dto';
import { PresenceService } from '../services/presence.service';

@ApiTags('Pages - Search & Presence')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/pages')
@UseGuards(JwtAuthGuard, AuthzGuard)
@RequirePermission(Permission.DOCUMENT_READ)
export class PresenceController {
  constructor(private readonly presenceService: PresenceService) {}

  private resolveCoordinates(
    params: { spaceId?: string; pageId?: string },
    space?: string | { id: string; spaceId?: string } | null,
    queryPageId?: string,
    req?: AuthenticatedRequest,
  ): { spaceId?: string; targetId: string } {
    const { spaceId, pageId } = resolvePageControllerCoordinates(
      params,
      space,
      queryPageId,
      req,
    );
    return {
      spaceId: spaceId || undefined,
      targetId: pageId || params.pageId || spaceId,
    };
  }

  @Get('spaces/:spaceId/docs/:pageId/presence')
  @ApiOperation({ summary: 'Get active collaborator presence snapshot' })
  @ApiEnvelopeResponse(PresenceResponseDto)
  async getPresence(
    @Param('pageId') pageId?: string,
    @Query('pageId') queryPageId?: string,
    @Req() req?: AuthenticatedRequest,
    @ResolvedSpace()
    space?: string | { id: string; spaceId?: string } | null,
  ) {
    const { spaceId: resolvedSpaceId, targetId } = this.resolveCoordinates(
      { pageId },
      space,
      queryPageId,
      req,
    );
    const { users, realtimeAvailable } =
      await this.presenceService.collectPresence(targetId, resolvedSpaceId);
    return { activeUsers: users, presence: users, realtimeAvailable };
  }
}
