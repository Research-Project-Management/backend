import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsArray,
  IsNumber,
  IsOptional,
  IsString,
  IsUrl,
} from 'class-validator';

export class AddOverviewLinkDto {
  @ApiProperty({ example: 'Project website' })
  @IsString()
  title!: string;

  @ApiProperty({ example: 'https://example.org' })
  @IsUrl({ require_tld: false })
  url!: string;
}

export class AddOverviewAttachmentDto {
  @ApiProperty({ example: 'protocol.pdf' })
  @IsString()
  filename!: string;

  @ApiProperty({ example: 'https://storage.example.org/protocol.pdf' })
  @IsUrl({ require_tld: false })
  url!: string;

  @ApiPropertyOptional({ example: 1024 })
  @IsOptional()
  @IsNumber()
  size?: number;

  @ApiPropertyOptional({ example: 'application/pdf' })
  @IsOptional()
  @IsString()
  mimeType?: string;
}

export class OverviewLinkDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  createdAt!: string;
}

export class OverviewAttachmentDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  filename!: string;

  @ApiProperty()
  url!: string;

  @ApiProperty()
  size!: number;

  @ApiProperty()
  mimeType!: string;

  @ApiProperty()
  createdAt!: string;
}

export class OverviewResourcesResponseDto {
  @ApiProperty({ type: [OverviewLinkDto] })
  links!: OverviewLinkDto[];

  @ApiProperty({ type: [OverviewAttachmentDto] })
  attachments!: OverviewAttachmentDto[];
}

export class UpdateOverviewLayoutDto {
  @ApiProperty({ type: [String], example: ['status', 'milestones'] })
  @IsArray()
  @IsString({ each: true })
  layout!: string[];
}

export class OverviewLayoutResponseDto {
  @ApiProperty({ type: [String] })
  layout!: string[];
}
