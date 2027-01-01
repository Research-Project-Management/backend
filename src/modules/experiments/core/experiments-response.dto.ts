import { ApiProperty } from '@nestjs/swagger';

export class ExperimentResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  spaceId!: string;

  @ApiProperty({ example: 'EXP-001' })
  code!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty({ example: 'ai-ml' })
  domain!: string;

  @ApiProperty({ type: String, nullable: true })
  hypothesis!: string | null;

  @ApiProperty({ example: 'open' })
  conclusionStatus!: string;

  @ApiProperty({ type: String, nullable: true })
  conclusionSummary!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  paperRefId!: string | null;

  @ApiProperty({ type: String, format: 'uuid', nullable: true })
  protocolId!: string | null;

  @ApiProperty({ format: 'uuid' })
  createdById!: string;

  @ApiProperty({ type: Date, nullable: true })
  deletedAt!: Date | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;

  @ApiProperty({ type: Date })
  updatedAt!: Date;
}

export class ExperimentRunCountDto {
  @ApiProperty({ type: Number, description: 'Non-deleted runs' })
  runs!: number;
}

export class ExperimentWithCountResponseDto extends ExperimentResponseDto {
  @ApiProperty({ type: ExperimentRunCountDto })
  _count!: ExperimentRunCountDto;
}

export class AcmSubfieldResponseDto {
  @ApiProperty()
  code!: string;

  @ApiProperty()
  label!: string;
}

export class AcmDomainSpecResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  acmCategory!: string;

  @ApiProperty({ type: [AcmSubfieldResponseDto] })
  subfields!: AcmSubfieldResponseDto[];
}

export class EvaluationCapabilityResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  label!: string;

  @ApiProperty()
  description!: string;

  @ApiProperty({ type: [String] })
  acceptedSignalTypes!: string[];

  @ApiProperty()
  manualInputSupported!: boolean;

  @ApiProperty()
  rendererAvailable!: boolean;

  @ApiProperty({ enum: ['available', 'planned'] })
  status!: string;
}

export class LibraryPaperSummaryResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true, required: false })
  doi?: string | null;

  @ApiProperty({ type: String, nullable: true, required: false })
  abstract?: string | null;

  @ApiProperty({ type: Number, nullable: true, required: false })
  year?: number | null;

  @ApiProperty()
  itemType!: string;

  @ApiProperty({ type: [String] })
  authors!: string[];
}

export class ExperimentWorkItemResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty({ type: String, nullable: true })
  identifier!: string | null;

  @ApiProperty({ type: String })
  priority!: string;

  @ApiProperty({ type: Boolean })
  completed!: boolean;
}

export class WorkItemEntityLinkResponseDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty({ format: 'uuid' })
  workItemId!: string;

  @ApiProperty({ example: 'experiment' })
  entityType!: string;

  @ApiProperty({ format: 'uuid' })
  entityId!: string;

  @ApiProperty({ type: String, nullable: true })
  description!: string | null;

  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  metadata!: Record<string, unknown> | null;

  @ApiProperty({ type: Date })
  createdAt!: Date;
}

export class LinkedExperimentSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;
}

export class LinkedRunExperimentRefDto {
  @ApiProperty()
  code!: string;

  @ApiProperty()
  name!: string;
}

export class LinkedRunSummaryDto {
  @ApiProperty({ format: 'uuid' })
  id!: string;

  @ApiProperty()
  name!: string;

  @ApiProperty()
  status!: string;

  @ApiProperty({ type: 'object', additionalProperties: true, nullable: true })
  summaryMetrics!: Record<string, unknown> | null;

  @ApiProperty({ format: 'uuid' })
  experimentId!: string;

  @ApiProperty({ type: LinkedRunExperimentRefDto })
  experiment!: LinkedRunExperimentRefDto;
}

export class WorkItemLinkListItemResponseDto extends WorkItemEntityLinkResponseDto {
  @ApiProperty({ type: ExperimentWorkItemResponseDto })
  workItem!: ExperimentWorkItemResponseDto;

  @ApiProperty({ type: LinkedRunSummaryDto, nullable: true })
  linkedRun!: LinkedRunSummaryDto | null;

  @ApiProperty({ type: LinkedExperimentSummaryDto, nullable: true })
  linkedExperiment!: LinkedExperimentSummaryDto | null;
}

export class UnlinkWorkItemResponseDto {
  @ApiProperty({ example: true })
  unlinked!: boolean;
}

export class ExperimentDeletionImpactResponseDto {
  @ApiProperty({ type: Number })
  runCount!: number;

  @ApiProperty({ type: Number })
  capsuleCount!: number;

  @ApiProperty({ type: Number })
  pageSyncCount!: number;

  @ApiProperty({ type: [String] })
  affectedPaths!: string[];
}

export class ExperimentDeleteResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;
}

export class ExperimentPermanentDeleteResponseDto {
  @ApiProperty({ example: true })
  deleted!: boolean;

  @ApiProperty({ example: true })
  permanent!: boolean;
}
