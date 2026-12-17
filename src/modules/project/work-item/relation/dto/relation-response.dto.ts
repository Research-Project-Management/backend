import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { VALID_RELATION_TYPES } from './relation.dto';
import type { RelationType } from '../types/relation.types';

export class CpmNodeSwaggerDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  durationDays!: number;

  @ApiProperty()
  es!: number;

  @ApiProperty()
  ef!: number;

  @ApiProperty()
  ls!: number;

  @ApiProperty()
  lf!: number;

  @ApiProperty()
  totalFloat!: number;

  @ApiProperty()
  freeFloat!: number;

  @ApiProperty()
  isCritical!: boolean;

  @ApiProperty({ type: [String] })
  predecessors!: string[];

  @ApiProperty({ type: [String] })
  successors!: string[];

  @ApiProperty()
  hasActualDates!: boolean;
}

export class CpmAnalysisSwaggerResponseDto {
  @ApiProperty({ type: 'object', additionalProperties: true })
  nodes!: Record<string, CpmNodeSwaggerDto>;

  @ApiProperty({ type: [String] })
  criticalPathItemIds!: string[];

  @ApiProperty({ type: [String] })
  criticalEdges!: string[];

  @ApiProperty({ type: [String] })
  violatedEdges!: string[];

  @ApiProperty()
  hasCycle!: boolean;

  @ApiProperty({ type: [String] })
  cycleNodeIds!: string[];

  @ApiProperty()
  projectDurationDays!: number;

  @ApiProperty({ type: [String] })
  topologicalOrder!: string[];
}

export class RelationTargetWorkItemDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  identifier?: string | null;

  @ApiPropertyOptional({ type: String })
  columnId?: string;

  @ApiPropertyOptional({ type: String })
  priority?: string;

  @ApiPropertyOptional({ type: Boolean })
  completed?: boolean;
}

export class EnrichedRelationItemDto {
  @ApiPropertyOptional({ type: String })
  id?: string;

  @ApiProperty()
  targetWorkItemId!: string;

  @ApiProperty({ enum: VALID_RELATION_TYPES })
  type!: RelationType;

  @ApiProperty()
  createdAt!: string;

  @ApiPropertyOptional({ type: RelationTargetWorkItemDto, nullable: true })
  targetWorkItem?: RelationTargetWorkItemDto | null;
}

export class WorkItemRelationsListResponseDto {
  @ApiProperty({ type: [EnrichedRelationItemDto] })
  relations!: EnrichedRelationItemDto[];
}

export class ViolatedRelationItemDto {
  @ApiProperty()
  relationId!: string;

  @ApiProperty({ enum: VALID_RELATION_TYPES })
  type!: RelationType;

  @ApiProperty()
  targetWorkItemId!: string;

  @ApiProperty()
  targetTitle!: string;

  @ApiProperty()
  reason!: string;

  @ApiProperty()
  isViolated!: boolean;
}

export class WorkItemViolationsResponseDto {
  @ApiProperty({ type: [ViolatedRelationItemDto] })
  violations!: ViolatedRelationItemDto[];
}
