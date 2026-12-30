import {
  Controller,
  Get,
  Post,
  Delete,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { InvitationService } from './invitation.service';
import { CreateProjectInvitationDto } from './dto/create-invitation.dto';
import { JoinByCodeDto } from './dto/join-by-code.dto';
import { ToggleLinkSharingDto } from './dto/toggle-link-sharing.dto';
import {
  AcceptOrJoinInvitationResponseDto,
  CreateInvitationResponseDto,
  InvitationMessageResponseDto,
  LinkSharingResponseDto,
  ProjectInvitationItemDto,
} from './dto/invitation-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { VerifiedEmailGuard } from '@/modules/identity/auth';
import type { AuthenticatedUser } from '@/modules/identity/identity.facade';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Project Invitations')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
@RequireProjectSpace()
export class InvitationController {
  constructor(private readonly invitationService: InvitationService) {}

  // ─── 1. Incoming Invitations (For Current User) ───────────────────────────

  @Get('projects/invitations/me')
  @ApiOperation({
    summary: 'Get all pending invitations received by current user',
    description:
      'Returns list of projects where other users invited the current user to join.',
  })
  @ApiEnvelopeResponse(ProjectInvitationItemDto, {
    isArray: true,
    description: 'List of received invitations',
  })
  async getMyInvitations(@CurrentUser() user: AuthenticatedUser) {
    return this.invitationService.getMyInvitations(user);
  }

  @Post('projects/invitations/:invitationId/accept')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Accept a project invitation' })
  @ApiEnvelopeResponse(AcceptOrJoinInvitationResponseDto, {
    description: 'Invitation accepted and joined project',
  })
  async acceptInvitation(
    @Param('invitationId') invitationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invitationService.acceptInvitation(invitationId, user);
  }

  @Post('projects/invitations/:invitationId/decline')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Decline a project invitation' })
  @ApiEnvelopeResponse(InvitationMessageResponseDto, {
    description: 'Invitation declined',
  })
  async declineInvitation(
    @Param('invitationId') invitationId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invitationService.declineInvitation(invitationId, user);
  }

  @Post('projects/invitations/join')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Join a project using an invite code, token, or identifier',
  })
  @ApiEnvelopeResponse(AcceptOrJoinInvitationResponseDto, {
    description: 'Joined project successfully',
  })
  async joinByCode(
    @Body() dto: JoinByCodeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.invitationService.joinByCode(dto.code, user);
  }

  // ─── 2. Project-level Invitations (Manage by Owner) ─────────────────────────

  @Get('spaces/:spaceId/invitations')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'List all invitations for a specific project' })
  @ApiEnvelopeResponse(ProjectInvitationItemDto, {
    isArray: true,
    description: 'Project invitations list',
  })
  async getProjectInvitations(@ResolvedSpace() projectId: string) {
    return this.invitationService.getProjectInvitations(projectId);
  }

  @Post('spaces/:spaceId/invitations')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard, VerifiedEmailGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'Invite a user to a project via email' })
  @ApiEnvelopeResponse(CreateInvitationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Invitation sent successfully',
  })
  async createInvitation(
    @ResolvedSpace() projectId: string,
    @Body() dto: CreateProjectInvitationDto,
    @CurrentUser('id') inviterId: string,
  ) {
    return this.invitationService.createInvitation(projectId, dto, inviterId);
  }

  @Delete('spaces/:spaceId/invitations/:invitationId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'Revoke a project invitation' })
  @ApiEnvelopeResponse(InvitationMessageResponseDto, {
    description: 'Invitation revoked',
  })
  async revokeInvitation(
    @ResolvedSpace() projectId: string,
    @Param('invitationId') invitationId: string,
  ) {
    return this.invitationService.revokeInvitation(projectId, invitationId);
  }

  // ─── 3. Project Link Sharing ────────────────────────────────────────────────

  @Get('spaces/:spaceId/link-sharing')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'Get link sharing settings for a project' })
  @ApiEnvelopeResponse(LinkSharingResponseDto, {
    description: 'Project link sharing settings',
  })
  async getLinkSharing(@ResolvedSpace() projectId: string) {
    return this.invitationService.getLinkSharing(projectId);
  }

  @Post('spaces/:spaceId/link-sharing')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'Toggle or regenerate link sharing for a project' })
  @ApiEnvelopeResponse(LinkSharingResponseDto, {
    description: 'Updated link sharing settings',
  })
  async toggleLinkSharing(
    @ResolvedSpace() projectId: string,
    @Body() dto: ToggleLinkSharingDto,
  ) {
    return this.invitationService.toggleLinkSharing(
      projectId,
      dto.enabled,
      dto.regenerate,
    );
  }
}
