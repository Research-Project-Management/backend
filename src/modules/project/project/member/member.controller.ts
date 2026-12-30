import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { MemberService } from './member.service';
import { AddProjectMemberDto, BulkAddProjectMembersDto } from './dto/add.dto';
import { UpdateProjectMemberDto } from './dto/update.dto';
import { QueryProjectMembersDto } from './dto/query.dto';
import { TransferOwnershipDto } from './dto/transfer.dto';
import {
  BulkAddProjectMembersResponseDto,
  MemberMessageResponseDto,
  ProjectMemberDetailResponseDto,
  ProjectMemberListResponseDto,
  ProjectMemberMutationResponseDto,
  TransferOwnershipResponseDto,
} from './dto/member-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzContext,
  AuthzGuard,
  CurrentAuthz,
  Permission,
  ProjectRoles,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';

@ApiTags('Project Members')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/spaces/:spaceId')
@UseGuards(JwtAuthGuard)
@RequireProjectSpace()
export class MemberController {
  constructor(private readonly memberService: MemberService) {}

  @Get('members')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary: 'List project members with filtering and pagination',
  })
  @ApiEnvelopeResponse(ProjectMemberListResponseDto, {
    description: 'List of members in project',
  })
  async getMembers(
    @ResolvedSpace() projectId: string,
    @Query() query: QueryProjectMembersDto,
  ) {
    return this.memberService.getMembers(projectId, query);
  }

  @Get('members/:userId')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get details of a specific project member' })
  @ApiEnvelopeResponse(ProjectMemberDetailResponseDto, {
    description: 'Member details',
  })
  async getMember(
    @ResolvedSpace() projectId: string,
    @Param('userId') userId: string,
  ) {
    return this.memberService.getMember(projectId, userId);
  }

  @Post('members')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({ summary: 'Add a member to the project' })
  @ApiEnvelopeResponse(ProjectMemberMutationResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Project member added successfully',
  })
  async addMember(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @CurrentAuthz() authz: AuthzContext | null,
    @Body() dto: AddProjectMemberDto,
  ) {
    return this.memberService.addMember(projectId, dto, actorId, authz?.role);
  }

  @Post('members/bulk')
  @HttpCode(HttpStatus.CREATED)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({
    summary: 'Bulk-add members to the project with designated roles',
  })
  @ApiEnvelopeResponse(BulkAddProjectMembersResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Added members count and list',
  })
  async bulkAddMembers(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @CurrentAuthz() authz: AuthzContext | null,
    @Body() dto: BulkAddProjectMembersDto,
  ) {
    return this.memberService.bulkAddMembers(
      projectId,
      dto,
      actorId,
      authz?.role,
    );
  }

  @Put('members/:userId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({
    summary: 'Update project member role (last-owner protected)',
  })
  @ApiEnvelopeResponse(ProjectMemberMutationResponseDto, {
    description: 'Project member role updated successfully',
  })
  async updateMemberRole(
    @ResolvedSpace() projectId: string,
    @Param('userId') userId: string,
    @CurrentUser('id') actorId: string,
    @CurrentAuthz() authz: AuthzContext | null,
    @Body() dto: UpdateProjectMemberDto,
  ) {
    return this.memberService.updateMemberRole(
      projectId,
      userId,
      dto,
      actorId,
      authz?.role,
    );
  }

  @Delete('members/:userId')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_MEMBERS)
  @ApiOperation({
    summary: 'Remove a member from the project (last-owner protected)',
  })
  @ApiEnvelopeResponse(MemberMessageResponseDto, {
    description: 'Project member removed successfully',
  })
  async removeMember(
    @ResolvedSpace() projectId: string,
    @Param('userId') userId: string,
    @CurrentUser('id') actorId: string,
    @CurrentAuthz() authz: AuthzContext | null,
  ) {
    return this.memberService.removeMember(
      projectId,
      userId,
      actorId,
      authz?.role,
    );
  }

  @Post('leave')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner', 'coordinator', 'contributor', 'reviewer')
  @ApiOperation({ summary: 'Leave project (last-owner protected)' })
  @ApiEnvelopeResponse(MemberMessageResponseDto, {
    description: 'Left project successfully',
  })
  async leaveProject(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.memberService.leaveProject(projectId, userId);
  }

  @Post('transfer-ownership')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AuthzGuard)
  @ProjectRoles('owner')
  @ApiOperation({
    summary: 'Transfer project ownership to another existing member',
  })
  @ApiEnvelopeResponse(TransferOwnershipResponseDto, {
    description: 'Project ownership transferred successfully',
  })
  async transferOwnership(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() dto: TransferOwnershipDto,
  ) {
    return this.memberService.transferOwnership(
      projectId,
      actorId,
      dto.newOwnerId,
    );
  }
}
