import { ApiProperty } from '@nestjs/swagger';

export class BffMetaDto {
  @ApiProperty({ enum: ['web'], example: 'web' })
  channel!: 'web';

  @ApiProperty({ example: false })
  partial!: boolean;

  @ApiProperty({ type: [String], example: [] })
  degradedSections!: string[];

  @ApiProperty({ type: [String], example: [] })
  timedOutSections!: string[];

  @ApiProperty({ type: [String], example: [] })
  circuitOpenSections!: string[];

  @ApiProperty({ example: false })
  cacheHit!: boolean;

  @ApiProperty({ example: '2026-12-16T00:00:00.000Z' })
  generatedAt!: string;

  @ApiProperty({ example: 18 })
  durationMs!: number;
}

export class BffEnvelopeResponseDto {
  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: 'Aggregated BFF payload',
  })
  data!: Record<string, unknown>;

  @ApiProperty({ type: BffMetaDto })
  meta!: BffMetaDto;
}
