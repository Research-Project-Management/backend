import { User, AuthProvider } from '@prisma/client';

export interface AuthSessionTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
}

export interface JwtTokenPayload {
  readonly sub: string;
  readonly id?: string;
  readonly sid?: string;
  readonly email: string;
  readonly name?: string;
  readonly status?: string;
  readonly isVerified?: boolean;
  readonly iat?: number;
  readonly exp?: number;
}

export interface FederatedProfile {
  readonly provider: AuthProvider;
  readonly providerSubjectId: string;
  readonly email: string;
  readonly name?: string;
  readonly avatar?: string;
  readonly profileData?: Record<string, unknown>;
}

export interface AuthSuccessPayload {
  readonly user: User;
  readonly tokens: AuthSessionTokens;
}

