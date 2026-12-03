import { createHmac } from 'node:crypto';
import type { IceServerConfig } from './call.types';

export interface BuildIceServersInput {
  stunUrls: string[];
  turnUrls: string[];
  turnSecret?: string;
  userId: string;
  ttlSeconds: number;
  nowSeconds?: number;
}

export const DEFAULT_STUN_URLS = [
  'stun:stun.l.google.com:19302',
  'stun:stun1.l.google.com:19302',
] as const;

/**
 * Generates time-limited coturn REST API credentials using HMAC-SHA1.
 * Follows RFC / coturn `--use-auth-secret` format:
 *   username = "<unixExpiry>:<userId>"
 *   credential = base64(HMAC-SHA1(turnSecret, username))
 */
export function createEphemeralTurnCredentials(
  userId: string,
  turnSecret: string,
  ttlSeconds: number,
  nowSeconds = Math.floor(Date.now() / 1000),
): { username: string; credential: string; ttlSeconds: number } {
  const safeTtl = Math.max(60, Math.min(ttlSeconds, 86_400));
  const expiry = nowSeconds + safeTtl;
  const username = `${expiry}:${userId}`;
  const credential = createHmac('sha1', turnSecret)
    .update(username)
    .digest('base64');

  return { username, credential, ttlSeconds: safeTtl };
}

export function parseCsvUrls(raw: string | undefined): string[] {
  if (!raw) {
    return [];
  }
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

export function buildIceServers(
  input: BuildIceServersInput,
): IceServerConfig[] {
  const servers: IceServerConfig[] = [];

  const stunUrls =
    input.stunUrls.length > 0 ? input.stunUrls : [...DEFAULT_STUN_URLS];
  if (stunUrls.length > 0) {
    servers.push({ urls: stunUrls });
  }

  const secret = input.turnSecret?.trim();
  if (input.turnUrls.length > 0 && secret) {
    const creds = createEphemeralTurnCredentials(
      input.userId,
      secret,
      input.ttlSeconds,
      input.nowSeconds,
    );
    servers.push({
      urls: input.turnUrls,
      username: creds.username,
      credential: creds.credential,
    });
  }

  return servers;
}
