import { ApiProperty } from '@nestjs/swagger';

export class SearchLineMatchResponseDto {
  @ApiProperty()
  line!: number;

  @ApiProperty()
  text!: string;

  @ApiProperty()
  matchStart!: number;

  @ApiProperty()
  matchEnd!: number;

  @ApiProperty()
  snippet!: string;
}

export class SearchFileResultResponseDto {
  @ApiProperty()
  fileId!: string;

  @ApiProperty()
  fileName!: string;

  @ApiProperty()
  isMainFile!: boolean;

  @ApiProperty()
  totalMatches!: number;

  @ApiProperty({ type: [SearchLineMatchResponseDto] })
  matches!: SearchLineMatchResponseDto[];
}

export class SearchDocumentsResponseDto {
  @ApiProperty()
  query!: string;

  @ApiProperty()
  totalFiles!: number;

  @ApiProperty()
  totalMatches!: number;

  @ApiProperty({ type: [SearchFileResultResponseDto] })
  results!: SearchFileResultResponseDto[];

  @ApiProperty()
  truncated!: boolean;
}

export class ReplaceDocumentsResponseDto {
  @ApiProperty()
  query!: string;

  @ApiProperty()
  replaceWith!: string;

  @ApiProperty()
  totalFilesAffected!: number;

  @ApiProperty()
  totalOccurrencesReplaced!: number;

  @ApiProperty({ type: [String] })
  affectedFileIds!: string[];

  @ApiProperty({ type: [String] })
  failedFileIds!: string[];
}
