import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  Req,
  Res,
  Redirect,
  HttpCode,
  HttpStatus,
  BadRequestException,
  UseGuards,
} from '@nestjs/common';
import { FastifyRequest, FastifyReply } from 'fastify';
import {
  ApiTags,
  ApiOperation,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';

import { AuthService } from './auth.service';
import { RegisterDto } from './dto/register.dto';
import { LoginDto } from './dto/login.dto';
import { LogoutRequestDto } from './dto/logout.dto';
import { ForgotPasswordDto } from './dto/forgot.dto';
import { OAuthExchangeDto } from './dto/oauth.dto';
import { ResetPasswordDto } from './dto/reset.dto';
import { VerifyEmailDto, ResendVerificationDto } from './dto/verify-email.dto';
import {
  AuthnResponseDto,
  TokenRefreshResponseDto,
  MessageResponseDto,
  SessionSummaryResponseDto,
  RevokedSessionsResponseDto,
} from './dto/response.dto';
import { Public } from './decorators/public.decorator';
import { CurrentUser } from './decorators/user.decorator';
import { JwtAuthGuard } from './guards/auth.guard';
import { ApiEnvelopeResponse, BypassEnvelope, UserRateLimit } from '@/core';

function extractRefreshTokenFromCookie(cookieHeader?: string): string | null {
  if (!cookieHeader) return null;
  const match = cookieHeader.match(/(?:^|;\s*)refresh_token=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : null;
}

function buildRefreshTokenCookie(
  token: string,
  maxAgeSeconds = 7 * 24 * 60 * 60,
): string {
  const isProd = process.env.NODE_ENV === 'production';
  const secure = isProd ? '; Secure' : '';
  return `refresh_token=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure}; Max-Age=${maxAgeSeconds}`;
}

function buildClearRefreshTokenCookie(): string {
  const isProd = process.env.NODE_ENV === 'production';
  const secure = isProd ? '; Secure' : '';
  return `refresh_token=; Path=/; HttpOnly; SameSite=Lax${secure}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT`;
}

@ApiTags('Identity')
@Controller('api/v1/auth')
@UseGuards(JwtAuthGuard)
export class AuthController {
  constructor(private readonly authnService: AuthService) {}

  @Public()
  @Post('register')
  @HttpCode(HttpStatus.CREATED)
  @UserRateLimit({ bucket: 'auth-register', keyType: 'ip' })
  @ApiOperation({ summary: 'Register a new user account' })
  @ApiEnvelopeResponse(AuthnResponseDto, {
    status: HttpStatus.CREATED,
    description: 'User registered successfully',
  })
  @ApiBadRequestResponse({
    description: 'Email already exists or invalid data',
  })
  async register(
    @Body() dto: RegisterDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthnResponseDto> {
    const result = await this.authnService.registerUser(dto);
    if (result?.refreshToken) {
      reply.header('Set-Cookie', buildRefreshTokenCookie(result.refreshToken));
    }
    return result;
  }

  @Public()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  @UserRateLimit({ bucket: 'auth-verify', keyType: 'ip' })
  @ApiOperation({
    summary: 'Verify user email with cryptographic verification token',
  })
  @ApiEnvelopeResponse(AuthnResponseDto, {
    status: HttpStatus.OK,
    description: 'Email verified successfully, session initiated',
  })
  @ApiBadRequestResponse({
    description: 'Invalid or expired verification token',
  })
  async verifyEmail(
    @Body() dto: VerifyEmailDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthnResponseDto> {
    const result = await this.authnService.verifyEmail(dto.token);
    if (result?.refreshToken) {
      reply.header('Set-Cookie', buildRefreshTokenCookie(result.refreshToken));
    }
    return result;
  }

  @Public()
  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @UserRateLimit([
    { bucket: 'auth-login-ip', keyType: 'ip' },
    { bucket: 'auth-verify', keyType: 'email' },
  ])
  @ApiOperation({ summary: 'Resend email verification token' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    status: HttpStatus.OK,
    description: 'Verification email resent if account is pending verification',
  })
  async resendVerification(
    @Body() dto: ResendVerificationDto,
  ): Promise<MessageResponseDto> {
    return this.authnService.resendVerification(dto.email);
  }

  @Public()
  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UserRateLimit([
    { bucket: 'auth-login-ip', keyType: 'ip' },
    { bucket: 'auth-login-target', keyType: 'email' },
  ])
  @ApiOperation({ summary: 'Authenticate user with email and password' })
  @ApiEnvelopeResponse(AuthnResponseDto, {
    status: HttpStatus.OK,
    description: 'Login successful',
  })
  @ApiUnauthorizedResponse({ description: 'Invalid email or password' })
  async login(
    @Body() dto: LoginDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthnResponseDto> {
    const result = await this.authnService.login(dto);
    if (result?.refreshToken) {
      reply.header('Set-Cookie', buildRefreshTokenCookie(result.refreshToken));
    }
    return result;
  }

  @Public()
  @BypassEnvelope()
  @Get('google')
  @Redirect()
  @ApiOperation({ summary: 'Initiate Google OAuth2 authentication flow' })
  async googleAuth() {
    const url = await this.authnService.getGoogleAuthUrl();
    return { url, statusCode: 302 };
  }

  @Public()
  @BypassEnvelope()
  @Get('google/callback')
  @Redirect()
  @ApiOperation({ summary: 'Handle Google OAuth2 callback' })
  async googleCallback(
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const result = await this.authnService.handleGoogleCallback(
      code,
      state,
      error,
    );
    return { url: result.redirectUrl, statusCode: 302 };
  }

  @Public()
  @BypassEnvelope()
  @Get('github')
  @Redirect()
  @ApiOperation({ summary: 'Initiate GitHub OAuth authentication flow' })
  async githubAuth() {
    const url = await this.authnService.getGithubAuthUrl();
    return { url, statusCode: 302 };
  }

  @Public()
  @BypassEnvelope()
  @Get('github/callback')
  @Redirect()
  @ApiOperation({ summary: 'Handle GitHub OAuth callback' })
  async githubCallback(
    @Query('code') code?: string,
    @Query('state') state?: string,
    @Query('error') error?: string,
  ) {
    const result = await this.authnService.handleGithubCallback(
      code,
      state,
      error,
    );
    return { url: result.redirectUrl, statusCode: 302 };
  }

  @Public()
  @Post('oauth/exchange')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary:
      'Exchange single-use OAuth ticket for JWT credentials securely in POST body',
  })
  @ApiEnvelopeResponse(AuthnResponseDto, {
    status: HttpStatus.OK,
    description: 'OAuth ticket successfully exchanged',
  })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired ticket' })
  async exchangeOAuthCode(
    @Body() body: OAuthExchangeDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<AuthnResponseDto> {
    if (!body?.code) {
      throw new BadRequestException('Exchange code is required');
    }
    const result = await this.authnService.exchangeOAuthTicket(body.code);
    if (result?.refreshToken) {
      reply.header('Set-Cookie', buildRefreshTokenCookie(result.refreshToken));
    }
    return result;
  }

  @Public()
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh access token with refresh token rotation',
  })
  @ApiEnvelopeResponse(TokenRefreshResponseDto, {
    status: HttpStatus.OK,
    description: 'New tokens issued',
  })
  @ApiUnauthorizedResponse({ description: 'Invalid or expired refresh token' })
  async refresh(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() dto?: LogoutRequestDto,
  ): Promise<TokenRefreshResponseDto> {
    const tokenFromCookie = extractRefreshTokenFromCookie(req.headers.cookie);
    const token = dto?.refreshToken || tokenFromCookie;
    if (!token) {
      throw new BadRequestException('Refresh token is required');
    }
    const result = await this.authnService.refresh(token);
    if (result?.refreshToken) {
      reply.header('Set-Cookie', buildRefreshTokenCookie(result.refreshToken));
    }
    return result;
  }

  @Public()
  @Post('logout')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke refresh token and terminate session' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    status: HttpStatus.OK,
    description: 'Logged out successfully',
  })
  async logout(
    @Req() req: FastifyRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
    @Body() dto?: LogoutRequestDto,
  ): Promise<MessageResponseDto> {
    const tokenFromCookie = extractRefreshTokenFromCookie(req.headers.cookie);
    const token = dto?.refreshToken || tokenFromCookie;
    reply.header('Set-Cookie', buildClearRefreshTokenCookie());
    return this.authnService.logout(token || undefined);
  }

  @Public()
  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @UserRateLimit([
    { bucket: 'auth-login-ip', keyType: 'ip' },
    { bucket: 'auth-forgot-password', keyType: 'email' },
  ])
  @ApiOperation({ summary: 'Request password reset email' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    status: HttpStatus.OK,
    description: 'Password reset request acknowledged',
  })
  async forgotPassword(@Body() dto: ForgotPasswordDto) {
    return this.authnService.forgotPassword(dto.email);
  }

  @Public()
  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @UserRateLimit({ bucket: 'auth-login-ip', keyType: 'ip' })
  @ApiOperation({ summary: 'Confirm password reset using token from email' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    status: HttpStatus.OK,
    description: 'Password reset successfully',
  })
  async resetPassword(@Body() dto: ResetPasswordDto) {
    return this.authnService.resetPassword(dto.token, dto.newPassword);
  }

  // ─── Active Sessions (User Story 3 & Multi-Device Governance) ─────────────

  @Get('sessions')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Get all active sessions for current user' })
  @ApiEnvelopeResponse(SessionSummaryResponseDto, {
    isArray: true,
    description: 'Active sessions for current user',
  })
  async getActiveSessions(
    @CurrentUser('id') userId: string,
    @Req() req: FastifyRequest & { user?: { sid?: string } },
  ) {
    const currentSessionId = req.user?.sid;
    return this.authnService.getActiveSessions(userId, currentSessionId);
  }

  @Post('sessions/revoke-others')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke all other active sessions except current device',
  })
  @ApiEnvelopeResponse(RevokedSessionsResponseDto, {
    description: 'Other sessions revoked',
  })
  async revokeOtherSessions(
    @CurrentUser('id') userId: string,
    @Req() req: FastifyRequest & { user?: { sid?: string } },
  ) {
    const currentSessionId = req.user?.sid;
    if (!currentSessionId) {
      throw new BadRequestException(
        'Current session identifier missing from token',
      );
    }
    return this.authnService.revokeAllOtherSessions(userId, currentSessionId);
  }

  @Post('sessions/:id/revoke')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Revoke a specific active session' })
  @ApiEnvelopeResponse(MessageResponseDto, {
    description: 'Session revoked successfully',
  })
  async revokeSession(
    @CurrentUser('id') userId: string,
    @Param('id') sessionId: string,
  ) {
    await this.authnService.revokeSession(userId, sessionId);
    return { message: 'Session revoked successfully' };
  }

  @Post('sessions/revoke-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Revoke all active sessions (Sign out of all devices)',
  })
  @ApiEnvelopeResponse(RevokedSessionsResponseDto, {
    description: 'All sessions revoked',
  })
  async revokeAllSessions(@CurrentUser('id') userId: string) {
    return this.authnService.revokeAllSessions(userId);
  }
}
