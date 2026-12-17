import { ApiProperty } from '@nestjs/swagger';
import { SnapshotDetailDto } from './snapshot.dto';

export class RestoreResultCountsDto {
  @ApiProperty({ type: Number })
  restoredFilesCount!: number;

  @ApiProperty({ type: [String] })
  restoredDocIds!: string[];
}

export class RestoreVersionResponseDto {
  @ApiProperty({ type: SnapshotDetailDto })
  restoredSnapshot!: SnapshotDetailDto;

  @ApiProperty({ type: SnapshotDetailDto })
  newSnapshot!: SnapshotDetailDto;

  @ApiProperty({ type: RestoreResultCountsDto })
  restoreResult!: RestoreResultCountsDto;
}

export class FlushHistoryResponseDto {
  @ApiProperty({ type: Boolean })
  flushed!: boolean;

  @ApiProperty({ type: SnapshotDetailDto, nullable: true })
  snapshot!: SnapshotDetailDto | null;
}
