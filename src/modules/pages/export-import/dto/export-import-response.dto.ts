import { ApiProperty } from '@nestjs/swagger';

export class ExportedDocumentResponseDto {
  @ApiProperty()
  filename!: string;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty()
  isBase64!: boolean;

  @ApiProperty()
  sizeBytes!: number;
}

export class ImportFromUrlResponseDto {
  @ApiProperty()
  filename!: string;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty()
  imported!: boolean;
}
