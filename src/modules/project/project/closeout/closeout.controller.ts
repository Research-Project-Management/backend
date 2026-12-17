import { Body, Controller, Get, Param, Patch, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CurrentUser, JwtAuthGuard } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';
import { CloseoutService } from './closeout.service';
import { UpdateProjectCloseoutDto } from './dto/closeout.dto';

@ApiTags('Project Closeout')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1/projects')
@UseGuards(JwtAuthGuard)
export class CloseoutController {
  constructor(private readonly service: CloseoutService) {}

  @Get(':projectId/closeout')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get project closeout record' })
  @ApiEnvelopeResponse(Object, { description: 'Project closeout' })
  get(@Param('projectId') projectId: string) {
    return this.service.get(projectId);
  }

  @Patch(':projectId/closeout')
  @UseGuards(AuthzGuard)
  @RequirePermission(Permission.PROJECT_MANAGE_SETTINGS)
  @ApiOperation({ summary: 'Save or complete a project closeout record' })
  @ApiEnvelopeResponse(Object, { description: 'Saved project closeout' })
  save(
    @Param('projectId') projectId: string,
    @CurrentUser('id') actorId: string,
    @Body() input: UpdateProjectCloseoutDto,
  ) {
    return this.service.save(projectId, actorId, input);
  }
}
