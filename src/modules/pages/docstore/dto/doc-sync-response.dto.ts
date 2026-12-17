import { ApiProperty } from '@nestjs/swagger';

export class DocSyncIncrementalResponseDto {
  @ApiProperty({ type: [String] })
  synced!: string[];

  @ApiProperty()
  total!: number;

  @ApiProperty()
  rootPageId!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: [String] })
  flushedLiveSessions!: string[];

  @ApiProperty({ type: [String] })
  rejected!: string[];
}

export class SpaceUpdaterFlushResponseDto {
  @ApiProperty()
  spaceId!: string;

  @ApiProperty()
  flushedDocs!: number;

  @ApiProperty()
  flushedDocsCount!: number;

  @ApiProperty({ type: [String] })
  flushedDocIds!: string[];

  @ApiProperty({ type: [String] })
  docIds!: string[];

  @ApiProperty({ type: [String] })
  skippedDocIds!: string[];

  @ApiProperty({ type: [String] })
  errors!: string[];

  @ApiProperty()
  durationMs!: number;

  @ApiProperty({ description: 'Epoch milliseconds' })
  timestamp!: number;
}
