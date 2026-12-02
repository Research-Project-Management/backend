import type {
  ProjectThroughputSeries,
  ThroughputGranularity,
  ThroughputPoint,
  ThroughputRange,
  ThroughputWorkItemRow,
} from '../types/analytics.types';

const RANGE_DAYS: Record<ThroughputRange, number> = {
  '14d': 14,
  '30d': 30,
  '90d': 90,
};

function toUtcDateKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startOfUtcDay(date: Date): Date {
  return new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()),
  );
}

function startOfIsoWeekUtc(date: Date): Date {
  const dayStart = startOfUtcDay(date);
  const dayOfWeek = dayStart.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  dayStart.setUTCDate(dayStart.getUTCDate() + diffToMonday);
  return dayStart;
}

/**
 * GoF Strategy Pattern for O(B) bucket enumeration and O(1) timestamp-to-bucket mapping.
 */
export interface ThroughputBucketStrategy {
  readonly granularity: ThroughputGranularity;
  toBucketKey(date: Date): string;
  generateBuckets(from: Date, to: Date): string[];
}

export class DailyBucketStrategy implements ThroughputBucketStrategy {
  readonly granularity: ThroughputGranularity = 'day';

  toBucketKey(date: Date): string {
    return toUtcDateKey(date);
  }

  generateBuckets(from: Date, to: Date): string[] {
    const buckets: string[] = [];
    const cursor = startOfUtcDay(from);
    const endMs = startOfUtcDay(to).getTime();
    while (cursor.getTime() <= endMs) {
      buckets.push(toUtcDateKey(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return buckets;
  }
}

export class WeeklyBucketStrategy implements ThroughputBucketStrategy {
  readonly granularity: ThroughputGranularity = 'week';

  toBucketKey(date: Date): string {
    return toUtcDateKey(startOfIsoWeekUtc(date));
  }

  generateBuckets(from: Date, to: Date): string[] {
    const buckets: string[] = [];
    const cursor = startOfIsoWeekUtc(from);
    const endMs = startOfIsoWeekUtc(to).getTime();
    while (cursor.getTime() <= endMs) {
      buckets.push(toUtcDateKey(cursor));
      cursor.setUTCDate(cursor.getUTCDate() + 7);
    }
    return buckets;
  }
}

const DAILY_STRATEGY = new DailyBucketStrategy();
const WEEKLY_STRATEGY = new WeeklyBucketStrategy();

export function resolveThroughputStrategy(
  range: ThroughputRange,
  granularity?: ThroughputGranularity,
): ThroughputBucketStrategy {
  const effective: ThroughputGranularity =
    granularity ?? (range === '90d' ? 'week' : 'day');
  return effective === 'week' ? WEEKLY_STRATEGY : DAILY_STRATEGY;
}

export function resolveThroughputWindow(
  range: ThroughputRange,
  now: Date = new Date(),
): { from: Date; to: Date } {
  const to = startOfUtcDay(now);
  const from = new Date(to);
  from.setUTCDate(from.getUTCDate() - (RANGE_DAYS[range] - 1));
  return { from, to };
}

/**
 * Pure O(W + B) single-pass throughput calculator using Map bucketing.
 */
export function computeProjectThroughput(
  projectId: string,
  items: readonly ThroughputWorkItemRow[],
  range: ThroughputRange = '30d',
  granularity?: ThroughputGranularity,
  now: Date = new Date(),
): ProjectThroughputSeries {
  const strategy = resolveThroughputStrategy(range, granularity);
  const { from, to } = resolveThroughputWindow(range, now);
  const bucketKeys = strategy.generateBuckets(from, to);

  const map = new Map<string, { created: number; completed: number }>();
  for (const key of bucketKeys) {
    map.set(key, { created: 0, completed: 0 });
  }

  const fromMs = from.getTime();
  const toEndMs = to.getTime() + 86_400_000 - 1;

  let totalCreated = 0;
  let totalCompleted = 0;

  for (const item of items) {
    const createdMs = item.createdAt.getTime();
    if (createdMs >= fromMs && createdMs <= toEndMs) {
      const bucket = map.get(strategy.toBucketKey(item.createdAt));
      if (bucket) {
        bucket.created += 1;
        totalCreated += 1;
      }
    }

    if (item.isCompleted) {
      const completedMs = item.updatedAt.getTime();
      if (completedMs >= fromMs && completedMs <= toEndMs) {
        const bucket = map.get(strategy.toBucketKey(item.updatedAt));
        if (bucket) {
          bucket.completed += 1;
          totalCompleted += 1;
        }
      }
    }
  }

  const points: ThroughputPoint[] = bucketKeys.map((bucket) => {
    const counts = map.get(bucket) ?? { created: 0, completed: 0 };
    return { bucket, created: counts.created, completed: counts.completed };
  });

  return {
    projectId,
    range,
    granularity: strategy.granularity,
    from: toUtcDateKey(from),
    to: toUtcDateKey(to),
    totals: {
      created: totalCreated,
      completed: totalCompleted,
      netDelta: totalCompleted - totalCreated,
    },
    points,
  };
}
