import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class RetractionDatabaseStatsResponseDto {
  @ApiProperty({ example: 50000 })
  totalRecords!: number;

  @ApiProperty({ example: 42000 })
  retractedCount!: number;

  @ApiProperty({ example: 8000 })
  cleanCount!: number;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'number' },
    example: { crossref: 30000, retraction_watch: 20000 },
  })
  sourceBreakdown!: Record<string, number>;

  @ApiProperty({ example: 5000 })
  inMemoryCached!: number;

  @ApiPropertyOptional({ type: Date, nullable: true })
  lastCheckedAt?: Date;
}

export class SeedRetractionDatabaseResponseDto {
  @ApiProperty({ example: 1500 })
  seeded!: number;
}

export class RetractionStatsResponseDto {
  @ApiProperty({ example: 100 })
  totalItems!: number;

  @ApiProperty({ example: 95 })
  checkedItems!: number;

  @ApiProperty({ example: 2 })
  retractedCount!: number;

  @ApiProperty({ example: 1 })
  expressionsOfConcernCount!: number;

  @ApiProperty({ example: 0 })
  manualCount!: number;
}

export class CheckLibraryRetractionsResponseDto {
  @ApiProperty({ example: 25 })
  scanned!: number;

  @ApiProperty({ example: 1 })
  newlyRetracted!: number;
}

export class RetractionSyncResultResponseDto {
  @ApiProperty({ example: 40 })
  totalEligible!: number;

  @ApiProperty({ example: 40 })
  scanned!: number;

  @ApiProperty({ example: 1 })
  newlyRetracted!: number;

  @ApiProperty({ example: 35 })
  stillClean!: number;

  @ApiProperty({ example: 1 })
  skippedManual!: number;

  @ApiProperty({ example: 3 })
  skippedUnverified!: number;

  @ApiProperty({ example: 0 })
  failed!: number;

  @ApiProperty({ example: 420 })
  durationMs!: number;
}

export class RetractionDetailsResponseDto {
  @ApiProperty({ example: 'retraction' })
  nature!: string;

  @ApiPropertyOptional()
  reason?: string;

  @ApiPropertyOptional()
  noticeUrl?: string;

  @ApiPropertyOptional()
  date?: string;

  @ApiProperty({
    enum: ['crossref', 'openalex', 'retraction_watch', 'manual'],
    example: 'crossref',
  })
  source!: string;
}

export class RetractionCheckResultResponseDto {
  @ApiProperty({ example: 'item-uuid' })
  itemId!: string;

  @ApiProperty({ example: false })
  isRetracted!: boolean;

  @ApiPropertyOptional({
    enum: ['retracted', 'clean', 'unknown'],
    example: 'clean',
  })
  status?: 'retracted' | 'clean' | 'unknown';

  @ApiPropertyOptional({ example: 'retraction' })
  nature?: string;

  @ApiPropertyOptional({ type: RetractionDetailsResponseDto })
  details?: RetractionDetailsResponseDto;

  @ApiProperty({ type: Date })
  checkedAt!: Date;
}
