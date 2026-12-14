import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { IceServerConfig } from '../domain/call.types';
import {
  buildIceServers,
  parseCsvUrls,
} from '../domain/turn-credentials.domain';

const DEFAULT_TURN_TTL_SECONDS = 43_200; // 12 hours

@Injectable()
export class TurnService {
  constructor(@Optional() private readonly config?: ConfigService) {}

  public getIceServersForUser(userId: string): {
    iceServers: IceServerConfig[];
    ttlSeconds: number;
  } {
    const stunUrls = parseCsvUrls(this.config?.get<string>('STUN_URLS'));
    const turnUrls = parseCsvUrls(this.config?.get<string>('TURN_URLS'));
    const turnSecret = this.config?.get<string>('TURN_SECRET')?.trim();

    const rawTtl = this.config?.get<string | number>(
      'TURN_CREDENTIAL_TTL_SECONDS',
    );
    const parsedTtl =
      typeof rawTtl === 'number' ? rawTtl : parseInt(rawTtl || '', 10);
    const rawValidTtl =
      Number.isFinite(parsedTtl) && parsedTtl > 0
        ? parsedTtl
        : DEFAULT_TURN_TTL_SECONDS;
    const ttlSeconds = Math.max(60, Math.min(rawValidTtl, 86_400));

    const iceServers = buildIceServers({
      stunUrls,
      turnUrls,
      turnSecret,
      userId,
      ttlSeconds,
    });

    return { iceServers, ttlSeconds };
  }
}
