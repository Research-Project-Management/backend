import {
  Controller,
  Get,
  Post,
  Body,
  Param,
  UseGuards,
  HttpCode,
  HttpStatus,
  ForbiddenException,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { SpaceScopeService } from '@/core';
import { AuthzService } from './authz.service';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import { RoleHierarchy, ROLE_DESCRIPTIONS } from './domain/role.enum';
import { ROLE_PERMISSIONS } from './domain/permission.matrix';
import {
  AccessCheckResultDto,
  CheckAccessDto,
  MemberAccessResponseDto,
  PermissionMatrixResponseDto,
} from './dto/authz.dto';

@ApiTags('Project Access Control')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class AuthzController {
  constructor(
    private readonly authzService: AuthzService,
    private readonly spaceScope: SpaceScopeService,
  ) {}

  @Get('spaces/:spaceId/access/my-permissions')
  @ApiOperation({
    summary:
      'Get current user access context, role, overrides, and effective permissions in a project',
  })
  @ApiEnvelopeResponse(MemberAccessResponseDto, {
    description: 'Active project role, overrides, and effective permissions',
  })
  async getMyAccess(
    @Param('spaceId') spaceId: string,
    @CurrentUser('id') userId: string,
  ): Promise<MemberAccessResponseDto> {
    const context = await this.spaceScope.resolveContext(spaceId, userId);
    return this.buildAccessResponse(context.projectId ?? userId, userId);
  }

  @Post('projects/access/check')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Verify if current user possesses permission or role in a project',
  })
  @ApiEnvelopeResponse(AccessCheckResultDto, {
    description: 'Evaluation result',
  })
  async checkAccess(
    @CurrentUser('id') userId: string,
    @Body() dto: CheckAccessDto,
  ) {
    const accessContext = await this.authzService.getMemberAccessContext(
      (await this.spaceScope.resolveContext(dto.spaceId, userId)).projectId ??
        userId,
      userId,
    );

    if (!accessContext) {
      return {
        allowed: false,
        role: null,
        reason: 'User is not a member of this project',
      };
    }

    if (
      dto.minRole &&
      !this.authzService.hasRole(accessContext.role, dto.minRole)
    ) {
      return {
        allowed: false,
        role: accessContext.role,
        reason: `Current role '${accessContext.role}' does not meet required level '${dto.minRole}'`,
      };
    }

    if (
      dto.permission &&
      !this.authzService.hasPermission(
        accessContext.role,
        dto.permission,
        accessContext.permissionOverrides,
        accessContext.permissionBitmask,
      )
    ) {
      return {
        allowed: false,
        role: accessContext.role,
        missingPermission: dto.permission,
        reason: `Member lacks permission '${dto.permission}' (Role: '${accessContext.role}', Overrides: ${JSON.stringify(accessContext.permissionOverrides)})`,
      };
    }

    return {
      allowed: true,
      role: accessContext.role,
      overrides: accessContext.permissionOverrides,
      effectivePermissions: accessContext.effectivePermissions,
    };
  }

  @Get('projects/access/matrix')
  @ApiOperation({
    summary: 'Get the 4-role baseline permission definitions and matrix',
  })
  @ApiEnvelopeResponse(PermissionMatrixResponseDto, {
    description: 'Full role permission matrix',
  })
  getPermissionMatrix() {
    return {
      roles: ROLE_DESCRIPTIONS,
      hierarchy: RoleHierarchy,
      permissions: ROLE_PERMISSIONS,
    };
  }

  private async buildAccessResponse(
    projectId: string,
    userId: string,
  ): Promise<MemberAccessResponseDto> {
    const accessContext = await this.authzService.getMemberAccessContext(
      projectId,
      userId,
    );

    if (!accessContext) {
      throw new ForbiddenException(
        'Access denied: You are not a member of this project',
      );
    }

    const roleDescription = ROLE_DESCRIPTIONS[accessContext.role];

    return {
      role: accessContext.role,
      level: RoleHierarchy[accessContext.role] || 0,
      label: roleDescription.label,
      description: roleDescription.description,
      overrides: accessContext.permissionOverrides,
      effectivePermissions: accessContext.effectivePermissions,
    };
  }
}
