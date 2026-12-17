import { ApiProperty } from '@nestjs/swagger';

export class ProtocolResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty({ example: 'PROTO-1' }) code!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ example: '1.0' }) version!: string;
  @ApiProperty({ type: String, nullable: true }) doi!: string | null;
  @ApiProperty({ type: String, nullable: true }) abstract!: string | null;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  steps!: Record<string, unknown>[];
  @ApiProperty() createdById!: string;
  @ApiProperty({ type: Date, nullable: true }) deletedAt!: Date | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}

export class SweepResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty() experimentId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ example: 'manual' }) method!: string;
  @ApiProperty({ example: 'active' }) status!: string;
  @ApiProperty({ type: Number, nullable: true }) maxTrials!: number | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  searchSpace!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  prunerConfig!: Record<string, unknown>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  secondaryObjectives!: Record<string, unknown>[];
  @ApiProperty() objectiveKey!: string;
  @ApiProperty({ example: 'maximize' }) objectiveDirection!: string;
  @ApiProperty({ type: String, nullable: true }) bestRunId!: string | null;
  @ApiProperty() createdById!: string;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}

export class SweepRunCountDto {
  @ApiProperty({ example: 3 }) runs!: number;
}

export class SweepListItemResponseDto extends SweepResponseDto {
  @ApiProperty({ type: SweepRunCountDto }) _count!: SweepRunCountDto;
}

export class SweepTrialResponseDto {
  @ApiProperty({ example: 1 }) trialNumber!: number;
  @ApiProperty() sweepId!: string;
  @ApiProperty() experimentId!: string;
  @ApiProperty() runId!: string;
  @ApiProperty() runName!: string;
  @ApiProperty() objectiveKey!: string;
  @ApiProperty({ example: 'maximize' }) objectiveDirection!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  hyperparameters!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  prunerConfig!: Record<string, unknown>;
}

export class SweepBestRunDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: Number }) objectiveValue!: number;
}

export class SweepWithRunsDto extends SweepResponseDto {
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  runs!: Record<string, unknown>[];
}

export class SweepAnalysisResponseDto {
  @ApiProperty() sweepId!: string;
  @ApiProperty({ type: SweepWithRunsDto }) sweep!: SweepWithRunsDto;
  @ApiProperty({ type: 'object', additionalProperties: true })
  searchSpace!: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true })
  prunerConfig!: Record<string, unknown>;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  secondaryObjectives!: Record<string, unknown>[];
  @ApiProperty({ type: [String] }) paretoOptimalRunIds!: string[];
  @ApiProperty({ type: String, nullable: true }) bestRunId!: string | null;
  @ApiProperty({ type: Number, nullable: true }) bestValue!: number | null;
  @ApiProperty({ type: SweepBestRunDto, nullable: true })
  bestRun!: SweepBestRunDto | null;
  @ApiProperty({
    type: 'array',
    items: { type: 'object', additionalProperties: true },
  })
  parameterImportance!: Record<string, unknown>[];
  @ApiProperty({ example: 10 }) trialCount!: number;
  @ApiProperty({ example: 2 }) prunedCount!: number;
}

export class CapsuleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty() runId!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: String, nullable: true }) gitCommit!: string | null;
  @ApiProperty({ type: String, nullable: true }) dockerDigest!: string | null;
  @ApiProperty({ type: String, nullable: true }) baseImage!: string | null;
  @ApiProperty({ type: String, nullable: true }) pythonVersion!: string | null;
  @ApiProperty({ type: String, nullable: true }) cudaVersion!: string | null;
  @ApiProperty({ type: String, nullable: true }) reproCommand!: string | null;
  @ApiProperty({ type: String, nullable: true }) gitDiffPatch!: string | null;
  @ApiProperty({ type: String, nullable: true }) envLockText!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  manifest!: Record<string, unknown>;
  @ApiProperty({ example: 'unverified' }) verificationStatus!: string;
  @ApiProperty({ type: Date, nullable: true }) verifiedAt!: Date | null;
  @ApiProperty({ type: String, nullable: true }) attestationHash!:
    string | null;
  @ApiProperty({ type: 'object', additionalProperties: true })
  attestationReport!: Record<string, unknown>;
  @ApiProperty() createdById!: string;
  @ApiProperty({ type: Date }) createdAt!: Date;
  @ApiProperty({ type: Date }) updatedAt!: Date;
}

export class CapsuleBundleResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() filenameSlug!: string;
  @ApiProperty() manifestJson!: string;
  @ApiProperty() readmeMarkdown!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  files!: Record<string, unknown>;
}

export class CapsuleAttestationResponseDto {
  @ApiProperty() capsuleId!: string;
  @ApiProperty({ example: 'verified' }) status!: string;
  @ApiProperty() attestationHash!: string;
  @ApiProperty({ type: Number }) maxRelativeDrift!: number;
  @ApiProperty({ type: String, nullable: true }) verifierHost!: string | null;
  @ApiProperty({ type: String }) verifiedAt!: string;
}

export class AuditLogEntryResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty() entityType!: string;
  @ApiProperty() entityId!: string;
  @ApiProperty() actorId!: string;
  @ApiProperty() action!: string;
  @ApiProperty() prevHash!: string;
  @ApiProperty() entryHash!: string;
  @ApiProperty({ type: 'object', additionalProperties: true })
  details!: Record<string, unknown>;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class AuditLogListResponseDto {
  @ApiProperty({ type: [AuditLogEntryResponseDto] })
  items!: AuditLogEntryResponseDto[];
  @ApiProperty() chainValid!: boolean;
  @ApiProperty({ type: Number, nullable: true }) brokenAtIndex!: number | null;
  @ApiProperty({ example: 0 }) totalEntries!: number;
}

export class ExperimentTokenResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() spaceId!: string;
  @ApiProperty() name!: string;
  @ApiProperty() prefix!: string;
  @ApiProperty() createdById!: string;
  @ApiProperty({ type: Date, nullable: true }) lastUsedAt!: Date | null;
  @ApiProperty({ type: Date, nullable: true }) expiresAt!: Date | null;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class IssuedTokenResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() prefix!: string;
  @ApiProperty({ description: 'Raw secret; shown only once.' })
  token!: string;
  @ApiProperty({ type: Date }) createdAt!: Date;
}

export class DeletedResponseDto {
  @ApiProperty({ example: true }) deleted!: boolean;
}

export class RevokedResponseDto {
  @ApiProperty({ example: true }) revoked!: boolean;
}
