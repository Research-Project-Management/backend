import { registerAs } from '@nestjs/config';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

export type AuthzEnforcementMode = 'off' | 'report' | 'enforce';

export interface AuthzConfig {
  enforcementMode: AuthzEnforcementMode;
  operatorUserIds: string[];
}

export const authzConfig = registerAs('authz', (): AuthzConfig => {
  const rawEnforcementMode = (
    process.env.ACCESS_CONTROL_MODE || 'enforce'
  ).toLowerCase();
  const enforcementMode: AuthzEnforcementMode =
    rawEnforcementMode === 'off'
      ? 'off'
      : rawEnforcementMode === 'report'
        ? 'report'
        : 'enforce';

  const rawOperatorIds = process.env.OPERATOR_USER_IDS || '';
  const operatorUserIds = rawOperatorIds
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  return {
    enforcementMode,
    operatorUserIds,
  };
});

@Injectable()
export class AuthzConfigService {
  constructor(private readonly configService: ConfigService) {}

  get config(): AuthzConfig {
    return this.configService.get<AuthzConfig>('authz') || authzConfig();
  }

  get enforcementMode(): AuthzEnforcementMode {
    return this.config.enforcementMode;
  }

  get operatorUserIds(): string[] {
    return this.config.operatorUserIds;
  }

  isOperator(userId?: string | null): boolean {
    if (!userId) {
      return false;
    }
    return this.operatorUserIds.includes(userId);
  }
}
