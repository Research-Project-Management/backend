import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
} from '@nestjs/common';
import type { Socket } from 'socket.io';
import type { WsUserSession } from '../../core/auth';
import {
  RealtimeAccessDeniedException,
  RealtimeAuthRequiredException,
  RealtimeValidationFailedException,
} from '../../core/errors';
import {
  EXPERIMENTS_ACCESS_PORT,
  type ExperimentsAccessPort,
  type ResolvedExperimentSpaceAccess,
} from '../../ports/experiments';

export interface ExperimentsSocketData extends Partial<WsUserSession> {
  resolvedExperimentSpace?: ResolvedExperimentSpaceAccess;
  joinedProjectSpaces?: Record<string, string[]>;
}

@Injectable()
export class ExperimentsWsGuard implements CanActivate {
  constructor(
    @Inject(EXPERIMENTS_ACCESS_PORT)
    private readonly accessPort: ExperimentsAccessPort,
  ) {}

  public async canActivate(context: ExecutionContext): Promise<boolean> {
    const ws = context.switchToWs();
    const client = ws.getClient<Socket>();
    const payload = ws.getData<{ spaceId?: unknown }>();

    const session = client?.data as ExperimentsSocketData | undefined;
    if (
      !session?.authenticated ||
      typeof session.userId !== 'string' ||
      session.userId.length === 0
    ) {
      throw new RealtimeAuthRequiredException();
    }

    if (
      typeof payload?.spaceId !== 'string' ||
      payload.spaceId.trim().length === 0
    ) {
      throw new RealtimeValidationFailedException('Invalid spaceId');
    }

    const resolved = await this.accessPort.resolveReadAccess(
      session.userId,
      payload.spaceId.trim(),
    );
    if (!resolved) {
      throw new RealtimeAccessDeniedException(
        'Access denied to experiment space',
      );
    }

    client.data = {
      ...session,
      resolvedExperimentSpace: resolved,
    };

    return true;
  }
}
