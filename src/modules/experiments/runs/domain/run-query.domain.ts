// ============================================================================
// Pure Domain: Structured Scientific Query Filter DSL, Safe Dynamic JSONB Sort,
// & Distributed Data Parallel (DDP Multi-Rank) Run Grouping
// ============================================================================

import type {
  ParamMap,
  MetricMap,
  RunSortField,
} from '../../core/types/experiments.type';

const SAFE_JSON_KEY_RE = /^[a-zA-Z0-9_./-]{1,64}$/;

export type DynamicRunSortSpec =
  | {
      readonly kind: 'column';
      readonly field:
        'createdAt' | 'updatedAt' | 'durationMs' | 'name' | 'status';
    }
  | { readonly kind: 'metric'; readonly key: string }
  | { readonly kind: 'param'; readonly key: string };

export function parseDynamicSortBy(raw?: string): DynamicRunSortSpec {
  const trimmed = raw?.trim() ?? '';
  if (
    trimmed === 'updatedAt' ||
    trimmed === 'durationMs' ||
    trimmed === 'name' ||
    trimmed === 'status' ||
    trimmed === 'createdAt'
  ) {
    return { kind: 'column', field: trimmed };
  }
  if (trimmed.startsWith('metric:')) {
    const key = trimmed.slice('metric:'.length).trim();
    if (SAFE_JSON_KEY_RE.test(key)) {
      return { kind: 'metric', key };
    }
  }
  if (trimmed.startsWith('param:')) {
    const key = trimmed.slice('param:'.length).trim();
    if (SAFE_JSON_KEY_RE.test(key)) {
      return { kind: 'param', key };
    }
  }
  return { kind: 'column', field: 'createdAt' };
}

export function isValidJsonFieldKey(key: string): boolean {
  return SAFE_JSON_KEY_RE.test(key);
}

export type FilterScope =
  'metric' | 'param' | 'tag' | 'status' | 'device' | 'rank' | 'benchmark';

export type FilterOperator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'contains';

export interface RunFilterPredicate {
  readonly scope: FilterScope;
  readonly key: string;
  readonly op: FilterOperator;
  readonly value: string | number | boolean;
}

const CLAUSE_RE =
  /^\s*([a-zA-Z0-9_./:-]+)\s*(<=|>=|!=|=|<|>|CONTAINS|contains)\s*(.+?)\s*$/;

function parseLiteralValue(raw: string): string | number | boolean {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'"))
  ) {
    return trimmed.slice(1, -1);
  }
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  const num = Number(trimmed);
  if (trimmed.length > 0 && Number.isFinite(num)) {
    return num;
  }
  return trimmed;
}

/**
 * Parses scientific filter expressions such as:
 * `metrics.val_loss < 0.25 AND params.lr <= 0.001 AND tags CONTAINS ablation AND rank = 0`
 */
export function parseRunFilterExpression(expr?: string): RunFilterPredicate[] {
  const raw = expr?.trim() ?? '';
  if (!raw) return [];

  const parts = raw.split(/\s+AND\s+/i);
  const predicates: RunFilterPredicate[] = [];

  for (const part of parts) {
    const match = CLAUSE_RE.exec(part);
    if (!match) continue;
    const lhs = match[1].trim();
    const rawOp = match[2].toLowerCase();
    const op: FilterOperator =
      rawOp === 'contains' ? 'contains' : (rawOp as FilterOperator);
    const value = parseLiteralValue(match[3]);

    if (lhs.startsWith('metrics.') || lhs.startsWith('metric:')) {
      const key = lhs.replace(/^metrics\.|^metric:/, '').trim();
      if (SAFE_JSON_KEY_RE.test(key)) {
        predicates.push({ scope: 'metric', key, op, value });
      }
    } else if (
      lhs.startsWith('params.') ||
      lhs.startsWith('config.') ||
      lhs.startsWith('param:')
    ) {
      const key = lhs.replace(/^params\.|^config\.|^param:/, '').trim();
      if (SAFE_JSON_KEY_RE.test(key)) {
        predicates.push({ scope: 'param', key, op, value });
      }
    } else if (lhs === 'tags' || lhs === 'tag') {
      predicates.push({
        scope: 'tag',
        key: 'tags',
        op: op === '!=' ? '!=' : 'contains',
        value: String(value).toLowerCase(),
      });
    } else if (lhs === 'status') {
      predicates.push({
        scope: 'status',
        key: 'status',
        op,
        value: String(value).toLowerCase(),
      });
    } else if (lhs === 'device') {
      predicates.push({
        scope: 'device',
        key: 'device',
        op,
        value: String(value),
      });
    } else if (lhs === 'rank' || lhs === 'nodeRank') {
      if (typeof value === 'number') {
        predicates.push({
          scope: 'rank',
          key: 'nodeRank',
          op,
          value: Math.trunc(value),
        });
      }
    } else if (lhs === 'benchmark' || lhs === 'benchmarkName') {
      predicates.push({
        scope: 'benchmark',
        key: 'benchmarkName',
        op,
        value: String(value),
      });
    }
  }

  return predicates.slice(0, 16);
}

function compareValues(
  actual: string | number | boolean | null | undefined,
  op: FilterOperator,
  expected: string | number | boolean,
): boolean {
  if (actual === null || actual === undefined) return false;
  if (op === 'contains') {
    return String(actual)
      .toLowerCase()
      .includes(String(expected).toLowerCase());
  }
  if (typeof actual === 'number' && typeof expected === 'number') {
    if (op === '=') return Math.abs(actual - expected) <= 1e-12;
    if (op === '!=') return Math.abs(actual - expected) > 1e-12;
    if (op === '<') return actual < expected;
    if (op === '<=') return actual <= expected;
    if (op === '>') return actual > expected;
    if (op === '>=') return actual >= expected;
  }
  const aStr = String(actual).toLowerCase();
  const eStr = String(expected).toLowerCase();
  if (op === '=') return aStr === eStr;
  if (op === '!=') return aStr !== eStr;
  return false;
}

export function evaluateRunFilterPredicates(
  run: {
    readonly status: string;
    readonly device?: string | null;
    readonly tags?: readonly string[];
    readonly nodeRank?: number | null;
    readonly benchmarkName?: string | null;
    readonly summaryMetrics: MetricMap;
    readonly hyperparameters: ParamMap;
  },
  predicates: readonly RunFilterPredicate[],
): boolean {
  for (const p of predicates) {
    if (p.scope === 'metric') {
      if (!compareValues(run.summaryMetrics[p.key], p.op, p.value))
        return false;
    } else if (p.scope === 'param') {
      if (!compareValues(run.hyperparameters[p.key], p.op, p.value))
        return false;
    } else if (p.scope === 'tag') {
      const needle = String(p.value).toLowerCase();
      const hit = (run.tags ?? []).some((t) =>
        t.toLowerCase().includes(needle),
      );
      if (!hit) return false;
    } else if (p.scope === 'status') {
      if (!compareValues(run.status, p.op, p.value)) return false;
    } else if (p.scope === 'device') {
      if (!compareValues(run.device ?? '', p.op, p.value)) return false;
    } else if (p.scope === 'rank') {
      if (!compareValues(run.nodeRank ?? 0, p.op, p.value)) return false;
    } else if (p.scope === 'benchmark') {
      if (!compareValues(run.benchmarkName ?? '', p.op, p.value)) return false;
    }
  }
  return true;
}

export interface DistributedRunNode {
  readonly id: string;
  readonly distributedGroup?: string | null;
  readonly worldSize?: number | null;
  readonly nodeRank?: number | null;
}

export interface DistributedGroupCluster<T extends DistributedRunNode> {
  readonly primary: T;
  readonly workers: readonly T[];
  readonly worldSize: number;
  readonly isDistributed: boolean;
}

/**
 * Collapses multi-process DDP worker runs sharing `distributedGroup` onto
 * their Rank-0 coordinator run while retaining child worker inspection.
 */
export function clusterDistributedRuns<T extends DistributedRunNode>(
  runs: readonly T[],
): DistributedGroupCluster<T>[] {
  const byGroup = new Map<string, T[]>();
  const standalone: DistributedGroupCluster<T>[] = [];

  for (const run of runs) {
    const grp = run.distributedGroup?.trim();
    if (!grp) {
      standalone.push({
        primary: run,
        workers: [run],
        worldSize: run.worldSize ?? 1,
        isDistributed: Boolean(run.worldSize && run.worldSize > 1),
      });
      continue;
    }
    const bucket = byGroup.get(grp) ?? [];
    bucket.push(run);
    byGroup.set(grp, bucket);
  }

  const clustered: DistributedGroupCluster<T>[] = [...standalone];
  for (const [, bucket] of byGroup) {
    const ordered = [...bucket].sort(
      (a, b) => (a.nodeRank ?? 0) - (b.nodeRank ?? 0),
    );
    const primary = ordered[0];
    const declaredWorld = ordered.reduce(
      (acc, r) => Math.max(acc, r.worldSize ?? 1),
      ordered.length,
    );
    clustered.push({
      primary,
      workers: ordered,
      worldSize: declaredWorld,
      isDistributed: true,
    });
  }

  return clustered;
}

export type LegacyOrDynamicSortField =
  RunSortField | `metric:${string}` | `param:${string}`;
