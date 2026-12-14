import { BadRequestException } from '@nestjs/common';
import { Prisma, User, UserProfile } from '@prisma/client';
import {
  decryptToken,
  encryptToken,
} from '@/modules/integrations/utils/integration-crypto.utils';
import { SanitizedUser } from '../types/user.type';

export interface PublicAiByokProviderConfig {
  id: string;
  name: string;
  provider: string;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
}

export interface PublicAiByokConfig {
  enabled: boolean;
  activeProvider: string;
  providers: Record<string, PublicAiByokProviderConfig>;
  // Mirrored from activeProvider for backward compatibility
  provider: string;
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
}

export function sanitizeUser(
  user: (User & { profile?: UserProfile | null }) | null | undefined,
): SanitizedUser | null {
  if (!user) return null;
  const { password: _password, profile, ...rest } = user;
  return {
    ...rest,
    name: profile?.name ?? 'User',
    avatar: profile?.avatar ?? null,
    profile: profile ?? null,
  };
}

export function formatBytes(bytes: number): string {
  if (bytes <= 0) return '0 MB';
  const megabytes = bytes / (1024 * 1024);
  if (megabytes < 1024) {
    return `${megabytes.toFixed(2)} MB`;
  }
  const gigabytes = megabytes / 1024;
  return `${gigabytes.toFixed(2)} GB`;
}

function asRecord(val: unknown): Record<string, unknown> {
  return val && typeof val === 'object' && !Array.isArray(val)
    ? (val as Record<string, unknown>)
    : {};
}

export function maskApiKeyHint(rawKey: string): string {
  const clean = rawKey.trim();
  if (!clean) return '';
  if (clean.length <= 8) return '••••••••';
  return `${clean.slice(0, 4)}••••${clean.slice(-4)}`;
}

interface StoredAiByokProvider {
  id: string;
  name: string;
  provider: string;
  model: string;
  baseUrl: string;
  encryptedApiKey: string;
  apiKeyHint: string;
}

interface NormalizedStoredAiByok {
  enabled: boolean;
  activeProvider: string;
  providers: Record<string, StoredAiByokProvider>;
}

function normalizeStoredAiByok(
  raw: Record<string, unknown>,
): NormalizedStoredAiByok {
  const providers: Record<string, StoredAiByokProvider> = {};
  const rawProviders = asRecord(raw.providers);

  for (const [key, val] of Object.entries(rawProviders)) {
    const entry = asRecord(val);
    const encryptedApiKey =
      typeof entry.encryptedApiKey === 'string' ? entry.encryptedApiKey : '';
    const apiKeyHint =
      typeof entry.apiKeyHint === 'string' && entry.apiKeyHint
        ? entry.apiKeyHint
        : encryptedApiKey
          ? '••••••••'
          : '';
    const providerType =
      typeof entry.provider === 'string' && entry.provider.trim()
        ? entry.provider.trim()
        : key;
    const name =
      typeof entry.name === 'string' && entry.name.trim()
        ? entry.name.trim()
        : (AI_BYOK_KEY_RULES[providerType]?.label ?? providerType);
    providers[key] = {
      id:
        typeof entry.id === 'string' && entry.id.trim() ? entry.id.trim() : key,
      name,
      provider: providerType,
      model: typeof entry.model === 'string' ? entry.model : '',
      baseUrl: typeof entry.baseUrl === 'string' ? entry.baseUrl : '',
      encryptedApiKey,
      apiKeyHint,
    };
  }

  // Backward compatibility: migrate legacy flat single-provider shape
  if (
    Object.keys(providers).length === 0 &&
    (typeof raw.encryptedApiKey === 'string' ||
      typeof raw.provider === 'string')
  ) {
    const legacyProvider =
      typeof raw.provider === 'string' && raw.provider.trim()
        ? raw.provider.trim()
        : 'openai';
    const encryptedApiKey =
      typeof raw.encryptedApiKey === 'string' ? raw.encryptedApiKey : '';
    const apiKeyHint =
      typeof raw.apiKeyHint === 'string' && raw.apiKeyHint
        ? raw.apiKeyHint
        : encryptedApiKey
          ? '••••••••'
          : '';
    if (encryptedApiKey || typeof raw.model === 'string') {
      providers[legacyProvider] = {
        id: legacyProvider,
        name: AI_BYOK_KEY_RULES[legacyProvider]?.label ?? legacyProvider,
        provider: legacyProvider,
        model: typeof raw.model === 'string' ? raw.model : '',
        baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
        encryptedApiKey,
        apiKeyHint,
      };
    }
  }

  const activeProvider =
    typeof raw.activeProvider === 'string' && raw.activeProvider.trim()
      ? raw.activeProvider.trim()
      : typeof raw.provider === 'string' && raw.provider.trim()
        ? raw.provider.trim()
        : 'openai';

  return {
    enabled: Boolean(raw.enabled),
    activeProvider,
    providers,
  };
}

export function sanitizeEditorConfigForClient(
  rawEditorConfig: Prisma.JsonValue | undefined,
): Prisma.JsonValue {
  const cfg = { ...asRecord(rawEditorConfig) };
  const rawByok = asRecord(cfg.aiByok);
  if (!Object.keys(rawByok).length) {
    return cfg as Prisma.JsonObject;
  }

  const normalized = normalizeStoredAiByok(rawByok);
  const publicProviders: Record<string, PublicAiByokProviderConfig> = {};
  for (const [key, entry] of Object.entries(normalized.providers)) {
    publicProviders[key] = {
      id: entry.id,
      name: entry.name,
      provider: entry.provider,
      model: entry.model,
      baseUrl: entry.baseUrl,
      hasApiKey: Boolean(entry.encryptedApiKey),
      apiKeyHint: entry.apiKeyHint,
    };
  }

  const active = publicProviders[normalized.activeProvider];
  const hasActiveKey = Boolean(active?.hasApiKey);

  const publicByok: PublicAiByokConfig = {
    enabled: normalized.enabled && hasActiveKey,
    activeProvider: normalized.activeProvider,
    providers: publicProviders,
    provider: active?.provider ?? normalized.activeProvider,
    model: active?.model ?? '',
    baseUrl: active?.baseUrl ?? '',
    hasApiKey: hasActiveKey,
    apiKeyHint: active?.apiKeyHint ?? '',
  };

  return {
    ...cfg,
    aiByok: publicByok as unknown as Prisma.JsonObject,
  };
}

const AI_BYOK_KEY_RULES: Record<
  string,
  { prefix?: string; minLength: number; label: string }
> = {
  openai: { prefix: 'sk-', minLength: 20, label: 'OpenAI' },
  gemini: { prefix: 'AIza', minLength: 20, label: 'Google Gemini' },
  openrouter: { prefix: 'sk-or-', minLength: 20, label: 'OpenRouter' },
  groq: { prefix: 'gsk_', minLength: 20, label: 'Groq Cloud' },
  deepseek: { prefix: 'sk-', minLength: 20, label: 'DeepSeek' },
  custom: { minLength: 8, label: 'Custom' },
};

function validateAiByokApiKey(provider: string, apiKey: string): void {
  if (/\s/.test(apiKey)) {
    throw new BadRequestException('API key must not contain spaces.');
  }
  const rule = AI_BYOK_KEY_RULES[provider] ?? AI_BYOK_KEY_RULES.custom;
  if (rule.prefix && !apiKey.startsWith(rule.prefix)) {
    throw new BadRequestException(
      `${rule.label} API keys must start with "${rule.prefix}".`,
    );
  }
  if (apiKey.length < rule.minLength) {
    throw new BadRequestException(
      `${rule.label} API key must be at least ${rule.minLength} characters.`,
    );
  }
}

function validateCustomBaseUrl(baseUrl: string): void {
  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') {
      throw new BadRequestException('Base URL must start with https://.');
    }
  } catch (err) {
    if (err instanceof BadRequestException) throw err;
    throw new BadRequestException('Base URL must be a valid https:// URL.');
  }
}

export function mergeAndEncryptEditorConfig(
  existingEditorConfig: Prisma.JsonValue | undefined,
  incomingEditorConfig: unknown,
): Prisma.InputJsonValue {
  const existing = asRecord(existingEditorConfig);
  const incoming = asRecord(incomingEditorConfig);
  const merged: Record<string, unknown> = {
    ...existing,
    ...incoming,
  };

  if ('aiByok' in incoming) {
    const normalized = normalizeStoredAiByok(asRecord(existing.aiByok));
    const nextByok = asRecord(incoming.aiByok);

    let activeProvider =
      typeof nextByok.activeProvider === 'string' &&
      nextByok.activeProvider.trim()
        ? nextByok.activeProvider.trim()
        : normalized.activeProvider;

    let enabled =
      typeof nextByok.enabled === 'boolean'
        ? nextByok.enabled
        : normalized.enabled;

    // Update or delete a specific profile slot if `id` or `provider` is supplied
    const targetId =
      typeof nextByok.id === 'string' && nextByok.id.trim()
        ? nextByok.id.trim()
        : typeof nextByok.provider === 'string' && nextByok.provider.trim()
          ? nextByok.provider.trim()
          : '';

    if (targetId) {
      const prevEntry = normalized.providers[targetId] ?? {
        id: targetId,
        name: '',
        provider:
          typeof nextByok.provider === 'string' && nextByok.provider.trim()
            ? nextByok.provider.trim()
            : 'openai',
        model: '',
        baseUrl: '',
        encryptedApiKey: '',
        apiKeyHint: '',
      };

      const providerType =
        typeof nextByok.provider === 'string' && nextByok.provider.trim()
          ? nextByok.provider.trim()
          : prevEntry.provider;
      const name =
        typeof nextByok.name === 'string' && nextByok.name.trim()
          ? nextByok.name.trim()
          : prevEntry.name ||
            (AI_BYOK_KEY_RULES[providerType]?.label ?? providerType);
      const model =
        typeof nextByok.model === 'string'
          ? nextByok.model.trim()
          : prevEntry.model;
      const baseUrl =
        typeof nextByok.baseUrl === 'string'
          ? nextByok.baseUrl.trim()
          : prevEntry.baseUrl;

      let encryptedApiKey = prevEntry.encryptedApiKey;
      let apiKeyHint = prevEntry.apiKeyHint;

      if (nextByok.clearApiKey === true) {
        encryptedApiKey = '';
        apiKeyHint = '';
      } else if (
        typeof nextByok.apiKey === 'string' &&
        nextByok.apiKey.trim().length > 0
      ) {
        const cleanKey = nextByok.apiKey.trim();
        validateAiByokApiKey(providerType, cleanKey);
        encryptedApiKey = encryptToken(cleanKey);
        apiKeyHint = maskApiKeyHint(cleanKey);
      }

      if (
        providerType === 'custom' &&
        (Boolean(encryptedApiKey) || baseUrl.length > 0)
      ) {
        if (!baseUrl) {
          throw new BadRequestException(
            'Base URL is required for Custom endpoints.',
          );
        }
        validateCustomBaseUrl(baseUrl);
      }

      if (Boolean(encryptedApiKey) && !model) {
        throw new BadRequestException('Model is required for this key.');
      }

      if (nextByok.clearApiKey === true) {
        delete normalized.providers[targetId];
        if (activeProvider === targetId) {
          const fallbackId = Object.keys(normalized.providers).find((key) =>
            Boolean(normalized.providers[key]?.encryptedApiKey),
          );
          if (fallbackId) {
            activeProvider = fallbackId;
          } else {
            enabled = false;
          }
        }
      } else {
        normalized.providers[targetId] = {
          id: targetId,
          name,
          provider: providerType,
          model,
          baseUrl,
          encryptedApiKey,
          apiKeyHint,
        };
        if (
          nextByok.setActive === true ||
          !normalized.providers[activeProvider]?.encryptedApiKey
        ) {
          activeProvider = targetId;
        }
      }
    }

    const activeEntry = normalized.providers[activeProvider];
    const hasActiveKey = Boolean(activeEntry?.encryptedApiKey);

    merged.aiByok = {
      enabled: enabled && hasActiveKey,
      activeProvider,
      providers: normalized.providers,
    };
  }

  return merged as Prisma.InputJsonValue;
}

export function resolveDecryptedLlmOverride(editorConfig: unknown): {
  api_key: string;
  credential_id: string;
  model?: string;
  base_url?: string;
} | null {
  const cfg = asRecord(editorConfig);
  const rawByok = asRecord(cfg.aiByok);
  if (!Object.keys(rawByok).length) return null;

  const normalized = normalizeStoredAiByok(rawByok);
  const active = normalized.providers[normalized.activeProvider];
  if (!normalized.enabled || !active?.encryptedApiKey) {
    return null;
  }
  try {
    const apiKey = decryptToken(active.encryptedApiKey).trim();
    if (!apiKey) return null;
    const model = active.model.trim();
    const baseUrl = active.baseUrl.trim();
    return {
      api_key: apiKey,
      credential_id: normalized.activeProvider,
      ...(model ? { model } : {}),
      ...(baseUrl ? { base_url: baseUrl } : {}),
    };
  } catch {
    return null;
  }
}
