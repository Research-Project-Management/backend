import {
  AuthProvider,
  Prisma,
  ThemePreference,
  User,
  UserProfile,
} from '@prisma/client';

export type UserWithProfile = User & { profile?: UserProfile | null };

export type SanitizedUser = Omit<User, 'password'> & {
  name: string;
  avatar: string | null;
  profile?: UserProfile | null;
};

/**
 * Strict Domain Model for User Settings (Read/Output).
 * Guaranteed non-null fields governed by database invariants and schema defaults.
 */
export interface UserSettingsEntity {
  theme: ThemePreference;
  locale: string;
  editorConfig: Prisma.JsonValue;
  preferences: Prisma.JsonValue;
}

/**
 * Mutation payload for updating settings (Write/PATCH).
 * Fields are legitimately optional as clients submit partial modifications.
 */
export interface UpdateUserSettingsInput {
  theme?: ThemePreference | 'light' | 'dark' | 'system';
  locale?: string;
  editorConfig?: Prisma.InputJsonValue;
  preferences?: Prisma.InputJsonValue;
  [key: string]: unknown;
}

export type UserSettingsData = UserSettingsEntity;

export interface UserStatsResult {
  projectsCount: number;
  filesCount: number;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  storageUsedFormatted: string;
  stickiesCount: number;
  workItemsCount: number;
  plan: string;
}

export interface FederatedIdentityLinkData {
  userId: string;
  provider: AuthProvider;
  providerSubjectId: string;
  email?: string;
  profileData?: Record<string, unknown>;
}

export interface OwnedProjectInfo {
  id: string;
  name: string;
  identifier: string;
  isArchived: boolean;
  memberCount: number;
}
