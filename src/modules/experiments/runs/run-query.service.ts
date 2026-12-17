import { BadRequestException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '@/core';
import type { ListRunsQuery } from '../core/types/experiments.type';
import {
  type DynamicRunSortSpec,
  parseDynamicSortBy,
  parseRunFilterExpression,
  type RunFilterPredicate,
} from './domain/run-query.domain';
import { decodeRunCursor, encodeRunCursor } from './domain/run-cursor.domain';
import { DEFAULT_HEARTBEAT_STALE_MS } from './domain/run.domain';

function escapeLikePattern(val: string): string {
  return val.replace(/[\\%_]/g, '\\$&');
}

function buildPredicateSql(p: RunFilterPredicate): Prisma.Sql {
  if (p.scope === 'metric' || p.scope === 'param') {
    const col =
      p.scope === 'metric'
        ? Prisma.raw('r.summary_metrics')
        : Prisma.raw('r.hyperparameters');

    if (typeof p.value === 'number') {
      const jsonVal = Prisma.sql`CASE WHEN jsonb_typeof(${col} -> ${p.key}) = 'number' THEN (${col} ->> ${p.key})::double precision ELSE NULL END`;
      if (p.op === '=')
        return Prisma.sql`${jsonVal} = ${p.value}::double precision`;
      if (p.op === '!=')
        return Prisma.sql`${jsonVal} <> ${p.value}::double precision`;
      if (p.op === '<')
        return Prisma.sql`${jsonVal} < ${p.value}::double precision`;
      if (p.op === '<=')
        return Prisma.sql`${jsonVal} <= ${p.value}::double precision`;
      if (p.op === '>')
        return Prisma.sql`${jsonVal} > ${p.value}::double precision`;
      if (p.op === '>=')
        return Prisma.sql`${jsonVal} >= ${p.value}::double precision`;
    }

    const textVal = String(p.value);
    if (p.op === 'contains') {
      return Prisma.sql`LOWER(COALESCE(${col} ->> ${p.key}, '')) LIKE ${`%${escapeLikePattern(textVal.toLowerCase())}%`} ESCAPE '\\'`;
    }
    if (p.op === '!=') {
      return Prisma.sql`LOWER(COALESCE(${col} ->> ${p.key}, '')) <> ${textVal.toLowerCase()}`;
    }
    return Prisma.sql`LOWER(COALESCE(${col} ->> ${p.key}, '')) = ${textVal.toLowerCase()}`;
  }

  if (p.scope === 'tag') {
    const tagVal = String(p.value).toLowerCase();
    return p.op === '!='
      ? Prisma.sql`NOT (${tagVal} = ANY(r.tags))`
      : Prisma.sql`${tagVal} = ANY(r.tags)`;
  }
  if (p.scope === 'status') {
    const val = String(p.value).toLowerCase();
    return p.op === '!='
      ? Prisma.sql`r.status::text <> ${val}`
      : Prisma.sql`r.status::text = ${val}`;
  }
  if (p.scope === 'device') {
    const val = String(p.value).toLowerCase();
    if (p.op === 'contains') {
      return Prisma.sql`LOWER(COALESCE(r.device, '')) LIKE ${`%${escapeLikePattern(val)}%`} ESCAPE '\\'`;
    }
    return p.op === '!='
      ? Prisma.sql`LOWER(COALESCE(r.device, '')) <> ${val}`
      : Prisma.sql`LOWER(COALESCE(r.device, '')) = ${val}`;
  }
  if (p.scope === 'rank' && typeof p.value === 'number') {
    const rankCol = Prisma.raw('COALESCE(r.node_rank, 0)');
    if (p.op === '=') return Prisma.sql`${rankCol} = ${p.value}::int`;
    if (p.op === '!=') return Prisma.sql`${rankCol} <> ${p.value}::int`;
    if (p.op === '<') return Prisma.sql`${rankCol} < ${p.value}::int`;
    if (p.op === '<=') return Prisma.sql`${rankCol} <= ${p.value}::int`;
    if (p.op === '>') return Prisma.sql`${rankCol} > ${p.value}::int`;
    if (p.op === '>=') return Prisma.sql`${rankCol} >= ${p.value}::int`;
  }
  if (p.scope === 'benchmark') {
    const val = String(p.value).toLowerCase();
    if (p.op === 'contains') {
      return Prisma.sql`LOWER(COALESCE(r.benchmark_name, '')) LIKE ${`%${escapeLikePattern(val)}%`} ESCAPE '\\'`;
    }
    return p.op === '!='
      ? Prisma.sql`LOWER(COALESCE(r.benchmark_name, '')) <> ${val}`
      : Prisma.sql`LOWER(COALESCE(r.benchmark_name, '')) = ${val}`;
  }
  return Prisma.sql`TRUE`;
}

function buildOrderBySql(
  spec: DynamicRunSortSpec,
  sortDir: 'asc' | 'desc',
): Prisma.Sql {
  const dir = sortDir === 'asc' ? Prisma.raw('ASC') : Prisma.raw('DESC');
  if (spec.kind === 'metric') {
    return Prisma.sql`(CASE WHEN jsonb_typeof(r.summary_metrics -> ${spec.key}) = 'number' THEN (r.summary_metrics ->> ${spec.key})::double precision ELSE NULL END) ${dir} NULLS LAST, r.created_at DESC, r.id DESC`;
  }
  if (spec.kind === 'param') {
    return Prisma.sql`(CASE WHEN jsonb_typeof(r.hyperparameters -> ${spec.key}) = 'number' THEN (r.hyperparameters ->> ${spec.key})::double precision ELSE NULL END) ${dir} NULLS LAST, (CASE WHEN jsonb_typeof(r.hyperparameters -> ${spec.key}) <> 'number' THEN (r.hyperparameters ->> ${spec.key}) ELSE NULL END) ${dir} NULLS LAST, r.created_at DESC, r.id DESC`;
  }
  if (spec.field === 'updatedAt')
    return Prisma.sql`r.updated_at ${dir}, r.id ${dir}`;
  if (spec.field === 'durationMs') {
    return Prisma.sql`r.duration_ms ${dir} NULLS LAST, r.created_at DESC, r.id DESC`;
  }
  if (spec.field === 'name') return Prisma.sql`r.name ${dir}, r.id ${dir}`;
  if (spec.field === 'status') {
    return Prisma.sql`r.status::text ${dir}, r.created_at DESC, r.id DESC`;
  }
  return Prisma.sql`r.created_at ${dir}, r.id ${dir}`;
}

@Injectable()
export class RunQueryRepository {
  constructor(private readonly prisma: PrismaService) {}

  needsAdvancedSql(query: ListRunsQuery): boolean {
    const sortSpec = parseDynamicSortBy(query.sortBy);
    if (sortSpec.kind !== 'column' || sortSpec.field === 'status') return true;
    if (
      query.filterExpr &&
      parseRunFilterExpression(query.filterExpr).length > 0
    ) {
      return true;
    }
    if (query.collapseDdp) return true;
    if (query.distributedGroup) return true;
    if (query.benchmarkName) return true;
    return false;
  }

  async findMatchingRunIds(query: ListRunsQuery): Promise<{
    ids: string[];
    total: number;
    nextCursor: string | null;
    hasNextPage: boolean;
  }> {
    const clauses: Prisma.Sql[] = [
      Prisma.sql`r.space_id = ${query.spaceId}::uuid`,
      query.onlyTrashed
        ? Prisma.sql`r.deleted_at IS NOT NULL`
        : Prisma.sql`r.deleted_at IS NULL AND e.deleted_at IS NULL`,
    ];

    if (query.experimentId) {
      clauses.push(Prisma.sql`r.experiment_id = ${query.experimentId}::uuid`);
    }
    if (query.sweepId) {
      clauses.push(Prisma.sql`r.sweep_id = ${query.sweepId}::uuid`);
    }
    if (query.status) {
      clauses.push(Prisma.sql`r.status::text = ${query.status}`);
    }
    if (query.device?.trim()) {
      clauses.push(Prisma.sql`r.device = ${query.device.trim()}`);
    }
    if (query.tag?.trim()) {
      clauses.push(Prisma.sql`${query.tag.trim().toLowerCase()} = ANY(r.tags)`);
    }
    if (query.distributedGroup?.trim()) {
      clauses.push(
        Prisma.sql`r.distributed_group = ${query.distributedGroup.trim()}`,
      );
    }
    if (query.benchmarkName?.trim()) {
      clauses.push(
        Prisma.sql`r.benchmark_name = ${query.benchmarkName.trim()}`,
      );
    }
    if (query.collapseDdp) {
      clauses.push(
        Prisma.sql`(r.distributed_group IS NULL OR COALESCE(r.node_rank, 0) = 0)`,
      );
    }
    if (query.onlyStarred) {
      clauses.push(Prisma.sql`r.is_starred = TRUE`);
    }
    if (query.onlyBaseline) {
      clauses.push(Prisma.sql`r.is_baseline = TRUE`);
    }
    if (query.onlySota) {
      clauses.push(Prisma.sql`r.is_sota = TRUE`);
    }
    if (query.onlyBenchmarks) {
      clauses.push(Prisma.sql`(r.is_baseline = TRUE OR r.is_sota = TRUE)`);
    }
    if (query.isStalled) {
      const cutoff = new Date(Date.now() - DEFAULT_HEARTBEAT_STALE_MS);
      clauses.push(
        Prisma.sql`r.status::text = 'running' AND COALESCE(r.last_heartbeat_at, r.started_at) < ${cutoff}`,
      );
    }
    if (query.search?.trim()) {
      const pat = `%${escapeLikePattern(query.search.trim().toLowerCase())}%`;
      clauses.push(
        Prisma.sql`(LOWER(r.name) LIKE ${pat} ESCAPE '\\' OR LOWER(COALESCE(r.git_branch, '')) LIKE ${pat} ESCAPE '\\' OR LOWER(COALESCE(r.device, '')) LIKE ${pat} ESCAPE '\\')`,
      );
    }

    const predicates = parseRunFilterExpression(query.filterExpr);
    for (const pred of predicates) {
      clauses.push(buildPredicateSql(pred));
    }

    const whereSql = Prisma.join(clauses, ' AND ');
    const sortSpec = parseDynamicSortBy(query.sortBy);
    const sortDir = query.sortDir === 'asc' ? 'asc' : 'desc';
    const orderSql = buildOrderBySql(sortSpec, sortDir);
    const take = Math.min(500, Math.max(1, query.limit ?? 100));
    const sortByKey = query.sortBy?.trim() || 'createdAt';

    let skip = Math.max(0, query.offset ?? 0);
    if (query.cursor) {
      const decoded = decodeRunCursor(query.cursor);
      if (
        !decoded ||
        decoded.mode !== 'offset' ||
        decoded.sortBy !== sortByKey ||
        decoded.sortDir !== sortDir
      ) {
        throw new BadRequestException('Invalid pagination cursor');
      }
      skip = decoded.offset;
    }

    const [idRows, countRows] = await Promise.all([
      this.prisma.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT r.id
        FROM experiment_runs r
        INNER JOIN experiments e ON e.id = r.experiment_id
        WHERE ${whereSql}
        ORDER BY ${orderSql}
        LIMIT ${take + 1}::int
        OFFSET ${skip}::int
      `),
      this.prisma.$queryRaw<Array<{ cnt: number }>>(Prisma.sql`
        SELECT COUNT(*)::int AS cnt
        FROM experiment_runs r
        INNER JOIN experiments e ON e.id = r.experiment_id
        WHERE ${whereSql}
      `),
    ]);

    const hasNextPage = idRows.length > take;
    const pageRows = hasNextPage ? idRows.slice(0, take) : idRows;
    const nextCursor = hasNextPage
      ? encodeRunCursor({
          v: 1,
          mode: 'offset',
          sortBy: sortByKey,
          sortDir,
          offset: skip + pageRows.length,
        })
      : null;

    return {
      ids: pageRows.map((row) => row.id),
      total: countRows[0]?.cnt ?? 0,
      nextCursor,
      hasNextPage,
    };
  }
}
