import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString } from 'class-validator';
import { isUUID } from 'class-validator';
import {
  RUN_STATUSES,
  type ListRunsQuery,
  type RunSortField,
  type RunStatus,
  type SortDirection,
} from '../core/types/experiments.type';

const INT4_MAX = 2_147_483_647;

export class ListRunsQueryDto {
  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsString()
  experimentId?: string;

  @ApiPropertyOptional({ format: 'uuid' })
  @IsOptional()
  @IsString()
  sweepId?: string;

  @ApiPropertyOptional({ enum: RUN_STATUSES })
  @IsOptional()
  @IsString()
  status?: RunStatus;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  device?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  tag?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  stalled?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  starred?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  baseline?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  sota?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  benchmarks?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  trashed?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  filterExpr?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  distributedGroup?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  collapseDdp?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  benchmarkName?: string;

  @ApiPropertyOptional({ type: String })
  @IsOptional()
  @IsString()
  sortBy?: RunSortField;

  @ApiPropertyOptional({ enum: ['asc', 'desc'] })
  @IsOptional()
  @IsString()
  sortDir?: SortDirection;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  limit?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  offset?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  cursor?: string;
}

export function parseOptionalIntQuery(
  raw: string | undefined,
  field: string,
): number | undefined {
  if (raw === undefined || raw.trim() === '') return undefined;
  const num = Number(raw);
  if (!Number.isInteger(num) || num < 0 || num > INT4_MAX) {
    throw new BadRequestException(
      `Query param "${field}" must be a non-negative 32-bit integer`,
    );
  }
  return num;
}

export function parseOptionalUuidQuery(
  raw: string | undefined,
  field: string,
): string | undefined {
  const trimmed = raw?.trim();
  if (!trimmed) return undefined;
  if (!isUUID(trimmed)) {
    throw new BadRequestException(
      `Query param "${field}" must be a valid UUID`,
    );
  }
  return trimmed;
}

export function buildListRunsQuery(
  params: ListRunsQueryDto & { spaceId: string },
): ListRunsQuery {
  if (
    params.status &&
    !(RUN_STATUSES as readonly string[]).includes(params.status)
  ) {
    throw new BadRequestException(`Invalid run status "${params.status}"`);
  }
  return {
    spaceId: params.spaceId,
    experimentId: parseOptionalUuidQuery(params.experimentId, 'experimentId'),
    sweepId: parseOptionalUuidQuery(params.sweepId, 'sweepId'),
    status: params.status,
    device: params.device?.trim() || undefined,
    tag: params.tag?.trim() || undefined,
    search: params.search?.trim() || undefined,
    filterExpr: params.filterExpr?.trim() || undefined,
    distributedGroup: params.distributedGroup?.trim() || undefined,
    collapseDdp: params.collapseDdp === 'true',
    benchmarkName: params.benchmarkName?.trim() || undefined,
    isStalled: params.stalled === 'true',
    onlyStarred: params.starred === 'true',
    onlyBaseline: params.baseline === 'true',
    onlySota: params.sota === 'true',
    onlyBenchmarks: params.benchmarks === 'true',
    onlyTrashed: params.trashed === 'true',
    sortBy: params.sortBy,
    sortDir: params.sortDir,
    limit: parseOptionalIntQuery(params.limit, 'limit'),
    offset: parseOptionalIntQuery(params.offset, 'offset'),
    cursor: params.cursor?.trim() || undefined,
  };
}
