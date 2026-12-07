/**
 * modules/pages/docstore/controllers/presence.controller.ts
 * Domain-focused controller exposing active collaborator presence snapshots
 * for internal AI context hydration (primary realtime transport is Socket.IO /pages).
 */

import { Controller, Get, Param, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth } from '@nestjs/swagger';
import { JwtAuthGuard } from '@/modules/identity/auth';
import {
  ProjectAccessGuard,
  RequireRole,
  Role,
  ResolvedSpace,
} from '@/modules/project/project/access';
import { AuthenticatedRequest } from '@/core';
import { resolvePageControllerCoordinates } from '@/modules/pages/core';
import { PresenceService } from '../services/presence.service';

@ApiTags('Pages - Search & Presence')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/pages')
@UseGuards(JwtAuthGuard, ProjectAccessGuard)
@RequireRole(Role.REVIEWER)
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

  @Get('docs/:pageId/presence')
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
