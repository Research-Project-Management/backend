import { CircuitBreaker } from '@/core/utils/circuit-breaker.util';

describe('CircuitBreaker', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const trip = async (cb: CircuitBreaker, n: number) => {
    for (let i = 0; i < n; i++) {
      await cb.execute(() => Promise.reject(new Error('x'))).catch(() => {});
    }
  };

  it('allows only one concurrent HALF_OPEN probe', async () => {
    const cb = new CircuitBreaker({
      name: 't',
      failureThreshold: 1,
      cooldownMs: 100,
    });
    await trip(cb, 1);
    jest.advanceTimersByTime(101);
    let release!: () => void;
    const op = jest.fn(
      () => new Promise<string>((r) => (release = () => r('ok'))),
    );
    const first = cb.execute(op);
    await expect(cb.execute(op)).rejects.toThrow(/OPEN/);
    expect(op).toHaveBeenCalledTimes(1);
    release();
    await first;
  });

  it('resets failureCount when re-opening from HALF_OPEN', async () => {
    const cb = new CircuitBreaker({
      name: 't',
      failureThreshold: 1,
      cooldownMs: 100,
      successThreshold: 1,
    });
    await trip(cb, 1);
    jest.advanceTimersByTime(101);
    await trip(cb, 1); // probe fails -> OPEN
    expect(cb.getState()).toBe('OPEN');
    expect(cb['failureCount']).toBe(0);
  });
});
