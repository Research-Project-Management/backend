import { CALL_REALTIME_DEFAULTS } from './config';

export class CallLifecycleScheduler {
  private readonly ringTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();
  private readonly disconnectTimers = new Map<
    string,
    ReturnType<typeof setTimeout>
  >();

  public scheduleRingTimeout(
    callId: string,
    onExpire: (callId: string) => Promise<void>,
  ): void {
    this.clearRingTimeout(callId);
    const timer = setTimeout(() => {
      this.ringTimers.delete(callId);
      void onExpire(callId);
    }, CALL_REALTIME_DEFAULTS.timing.ringTimeoutMs);
    this.ringTimers.set(callId, timer);
  }

  public clearRingTimeout(callId: string): void {
    const existing = this.ringTimers.get(callId);
    if (existing) {
      clearTimeout(existing);
      this.ringTimers.delete(callId);
    }
  }

  public scheduleDisconnectGrace(
    callId: string,
    userId: string,
    onGraceElapsed: (callId: string, userId: string) => Promise<void>,
  ): void {
    const key = `${callId}:${userId}`;
    this.clearDisconnectGrace(callId, userId);
    const timer = setTimeout(() => {
      this.disconnectTimers.delete(key);
      void onGraceElapsed(callId, userId);
    }, CALL_REALTIME_DEFAULTS.timing.disconnectGraceMs);
    this.disconnectTimers.set(key, timer);
  }

  public clearDisconnectGrace(callId: string, userId: string): void {
    const key = `${callId}:${userId}`;
    const existing = this.disconnectTimers.get(key);
    if (existing) {
      clearTimeout(existing);
      this.disconnectTimers.delete(key);
    }
  }

  public clearAll(): void {
    for (const timer of this.ringTimers.values()) {
      clearTimeout(timer);
    }
    this.ringTimers.clear();
    for (const timer of this.disconnectTimers.values()) {
      clearTimeout(timer);
    }
    this.disconnectTimers.clear();
  }
}
