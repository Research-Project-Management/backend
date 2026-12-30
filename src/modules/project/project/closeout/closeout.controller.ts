import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
  RequireProjectSpace,
  ResolvedSpace,
} from '@/modules/identity/authz';
import { CloseoutService } from './closeout.service';
import { UpdateProjectCloseoutDto } from './dto/closeout.dto';

@ApiTags('Project Closeout')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
@RequireProjectSpace()
export class CloseoutController {
  constructor(private readonly service: CloseoutService) {}

  @Get('spaces/:spaceId/project/closeout')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project closeout record' })
  @ApiEnvelopeResponse(Object, { description: 'Project closeout' })
  get(@ResolvedSpace() projectId: string) {
    return this.service.get(projectId);
  }

  @Patch('spaces/:spaceId/project/closeout')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({ summary: 'Save or complete a project closeout record' })
  @ApiEnvelopeResponse(Object, { description: 'Saved project closeout' })
  save(
    @ResolvedSpace() projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() input: UpdateProjectCloseoutDto,
  ) {
    return this.service.save(projectId, actorId, input);
  }
}
