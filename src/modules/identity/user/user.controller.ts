import {
  Controller,
  Get,
  Put,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { AuthProvider } from '@prisma/client';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { UserService } from './user.service';
import { UpdateProfileDto } from './dto/profile.dto';
import { ChangePasswordDto } from './dto/password.dto';
import { UpdateUserSettingsDto } from './dto/settings.dto';
import { JwtAuthGuard } from '../auth/guards/auth.guard';
import { CurrentUser } from '../auth/decorators/user.decorator';
import {
  MessageResponseDto,
  UserSummaryResponseDto,
} from '../auth/dto/response.dto';
import {
  UserProfileEnvelopeResponseDto,
  UserSettingsResponseDto,
  UpdateUserSettingsResponseDto,
  UserStatsResponseDto,
  UserSearchResultItemDto,
  UserIdentitiesResponseDto,
  UnlinkIdentityResponseDto,
} from './dto/response.dto';

@ApiTags('User & Account')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard)
export class UserController {
  constructor(private readonly userService: UserService) {}

  @Get('users/me')
  @ApiOperation({ summary: 'Get current user profile and account preferences' })
  @ApiEnvelopeResponse(UserProfileEnvelopeResponseDto, {
    description: 'Current user profile',
  })
  async getMe(@CurrentUser('id') userId: string) {
    return this.userService.getMe(userId);
  }

  @Put('users/profile')
  @ApiOperation({ summary: 'Update current user profile (name, avatar)' })
  @ApiEnvelopeResponse(UserProfileEnvelopeResponseDto, {
    description: 'Profile updated successfully',
  })
  async updateProfile(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateProfileDto,
  ) {
    return this.userService.updateProfile(userId, dto);
  }

  @Get('users/settings')
  @ApiOperation({ summary: 'Get current user account preferences & settings' })
  @ApiEnvelopeResponse(UserSettingsResponseDto, {
    description: 'Current user settings',
  })
  async getSettings(@CurrentUser('id') userId: string) {
    return this.userService.getSettings(userId);
  }

  @Put('users/settings')
  @ApiOperation({
    summary: 'Update current user account preferences & settings',
  })
  @ApiEnvelopeResponse(UpdateUserSettingsResponseDto, {
    description: 'Settings updated successfully',
  })
  async updateSettings(
    @CurrentUser('id') userId: string,
    @Body() dto: UpdateUserSettingsDto,
  ) {
    return this.userService.updateSettings(userId, dto);
  }

  @Put('users/change-password')
  @ApiOperation({ summary: 'Change current user password' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    description: 'Password updated successfully',
  })
  async changePassword(
    @CurrentUser('id') userId: string,
    @Body() dto: ChangePasswordDto,
  ) {
    return this.userService.changePassword(userId, dto);
  }

  @Get('users/search')
  @ApiOperation({
    summary: 'Search users by name or email (for project invitations)',
  })
  @ApiEnvelopeResponse(UserSummaryResponseDto, {
    isArray: true,
    description: 'List of matching users',
  })
  async searchUsers(
    @Query('query') query: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.userService.searchUsers(query, userId);
  }

  @Get('search')
  @ApiOperation({
    summary:
      'Global search across user entities (projects, work items, papers, pages, files, stickies)',
  })
  @ApiEnvelopeResponse(UserSearchResultItemDto, {
    isArray: true,
    description: 'Matching user entities across modules',
  })
  async searchUserEntities(
    @CurrentUser('id') userId: string,
    @Query('q') query: string,
  ) {
    return this.userService.searchAll(userId, query || '');
  }

  @Get('users/me/stats')
  @ApiOperation({
    summary: 'Get current user dashboard resource usage and statistics',
  })
  @ApiEnvelopeResponse(UserStatsResponseDto, {
    description: 'Current user resource usage statistics',
  })
  async getMyStats(@CurrentUser('id') userId: string) {
    return this.userService.getUserStats(userId);
  }

  @Get('users/me/identities')
  @ApiOperation({
    summary:
      'Get list of linked third-party identities (Google, GitHub, ORCID)',
  })
  @ApiEnvelopeResponse(UserIdentitiesResponseDto, {
    description: 'Linked third-party identities',
  })
  async getIdentities(@CurrentUser('id') userId: string) {
    return this.userService.getIdentities(userId);
  }

  @Delete('users/me/identities/:provider')
  @ApiOperation({ summary: 'Unlink a third-party identity from user account' })
  @ApiEnvelopeResponse(UnlinkIdentityResponseDto, {
    description: 'Third-party identity unlinked',
  })
  async unlinkIdentity(
    @CurrentUser('id') userId: string,
    @Param('provider') provider: AuthProvider,
  ) {
    return this.userService.unlinkIdentity(userId, provider);
  }

  @Delete('users/me')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Permanently delete current user account' })
  @ApiEnvelopeResponse(MessageResponseDto, { description: 'Account deleted' })
  async deleteMe(@CurrentUser('id') userId: string) {
    return this.userService.deleteMe(userId);
  }
}
