import {
  Controller,
  Get,
  Post,
  Patch,
  Delete,
  Param,
  ParseUUIDPipe,
  Body,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import {
  ApiTags,
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
} from '@nestjs/swagger';
import { JwtAuthGuard, CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  CurrentMember,
  MemberAccessContext,
  Permission,
  ProjectRoles,
  RequirePermission,
} from '@/modules/identity/authz';
import { StatusUpdateService } from './status-update.service';
import { CreateProjectStatusUpdateDto } from './dto/create-status-update.dto';
import { UpdateProjectStatusUpdateDto } from './dto/update-status-update.dto';

@ApiTags('Project Status Updates')
@ApiBearerAuth('JWT-auth')
@UseGuards(JwtAuthGuard, AuthzGuard)
@Controller('api/v1/spaces/:spaceId/status-updates')
export class StatusUpdateController {
  constructor(private readonly service: StatusUpdateService) {}

  @Get()
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({
    summary: 'List all status updates for a project (chronological)',
  })
  @ApiResponse({ status: 200, description: 'List of status updates' })
  getUpdates(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.service.getUpdates(spaceId);
  }

  @Get('latest')
  @RequirePermission(Permission.PROJECT_READ)
  @ApiOperation({ summary: 'Get the latest status update for a project' })
  @ApiResponse({ status: 200, description: 'Latest status update or null' })
  getLatestUpdate(@Param('spaceId', ParseUUIDPipe) spaceId: string) {
    return this.service.getLatestUpdate(spaceId);
  }

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Post a new status update for a project' })
  @ApiResponse({
    status: 201,
    description: 'Status update created successfully',
  })
  createUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @CurrentUser('id') userId: string,
    @Body() dto: CreateProjectStatusUpdateDto,
  ) {
    return this.service.createUpdate(spaceId, userId, dto);
  }

  @Patch(':updateId')
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Edit an existing status update' })
  @ApiResponse({
    status: 200,
    description: 'Status update updated successfully',
  })
  updateUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser('id') userId: string,
    @CurrentMember() member: MemberAccessContext | undefined,
    @Body() dto: UpdateProjectStatusUpdateDto,
  ) {
    return this.service.updateUpdate(
      spaceId,
      updateId,
      dto,
      userId,
      member?.role,
    );
  }

  @Delete(':updateId')
  @ProjectRoles('owner', 'coordinator', 'contributor')
  @ApiOperation({ summary: 'Delete a status update' })
  @ApiResponse({
    status: 200,
    description: 'Status update deleted successfully',
  })
  deleteUpdate(
    @Param('spaceId', ParseUUIDPipe) spaceId: string,
    @Param('updateId', ParseUUIDPipe) updateId: string,
    @CurrentUser('id') userId: string,
    @CurrentMember() member: MemberAccessContext | undefined,
  ) {
    return this.service.deleteUpdate(spaceId, updateId, userId, member?.role);
  }
}
