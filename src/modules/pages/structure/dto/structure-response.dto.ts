import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class ProjectSymbolLabelSwaggerDto {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;

  @ApiPropertyOptional({ type: String })
  context?: string;
}

export class ProjectSymbolCitationSwaggerDto {
  @ApiProperty()
  key!: string;

  @ApiProperty()
  type!: string;

  @ApiPropertyOptional({ type: String })
  title?: string;

  @ApiPropertyOptional({ type: String })
  author?: string;

  @ApiPropertyOptional({ type: String })
  year?: string;

  @ApiPropertyOptional({ type: String })
  journal?: string;

  @ApiPropertyOptional({ type: String })
  booktitle?: string;

  @ApiPropertyOptional({ type: String })
  publisher?: string;

  @ApiPropertyOptional({ type: String })
  doi?: string;

  @ApiPropertyOptional({ type: String })
  url?: string;

  @ApiPropertyOptional({ type: String })
  abstract?: string;

  @ApiPropertyOptional({ type: String })
  volume?: string;

  @ApiPropertyOptional({ type: String })
  number?: string;

  @ApiPropertyOptional({ type: String })
  pages?: string;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;

  @ApiPropertyOptional({ type: String })
  raw?: string;
}

export class ProjectSymbolCommandSwaggerDto {
  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: Number })
  argCount?: number;

  @ApiPropertyOptional({ type: Boolean })
  hasDefault?: boolean;

  @ApiPropertyOptional({ type: String })
  defaultValue?: string;

  @ApiPropertyOptional({ type: String })
  expansion?: string;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;

  @ApiProperty()
  signature!: string;
}

export class ProjectSymbolEnvironmentSwaggerDto {
  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: Number })
  argCount?: number;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;
}

export class ProjectSymbolPackageSwaggerDto {
  @ApiProperty()
  name!: string;

  @ApiPropertyOptional({ type: String })
  options?: string;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;
}

export class ProjectSymbolOutlineSwaggerDto {
  @ApiProperty()
  title!: string;

  @ApiProperty()
  level!: number;

  @ApiProperty()
  levelName!: string;

  @ApiProperty()
  file!: string;

  @ApiProperty()
  line!: number;

  @ApiProperty()
  from!: number;

  @ApiPropertyOptional({ type: () => [ProjectSymbolOutlineSwaggerDto] })
  children?: ProjectSymbolOutlineSwaggerDto[];
}

export class ProjectSymbolsSwaggerResponseDto {
  @ApiProperty({ type: String, nullable: true })
  rootDocPath!: string | null;

  @ApiProperty({ type: [ProjectSymbolLabelSwaggerDto] })
  labels!: ProjectSymbolLabelSwaggerDto[];

  @ApiProperty({ type: [ProjectSymbolCitationSwaggerDto] })
  citations!: ProjectSymbolCitationSwaggerDto[];

  @ApiProperty({ type: [ProjectSymbolCommandSwaggerDto] })
  customCommands!: ProjectSymbolCommandSwaggerDto[];

  @ApiProperty({ type: [ProjectSymbolEnvironmentSwaggerDto] })
  customEnvironments!: ProjectSymbolEnvironmentSwaggerDto[];

  @ApiProperty({ type: [ProjectSymbolPackageSwaggerDto] })
  packages!: ProjectSymbolPackageSwaggerDto[];

  @ApiProperty({ type: [String] })
  bibliographies!: string[];

  @ApiProperty({ type: [String] })
  includedFiles!: string[];

  @ApiProperty({ type: [String] })
  imageFiles!: string[];

  @ApiProperty({ type: [String] })
  files!: string[];

  @ApiProperty({ type: [String] })
  images!: string[];

  @ApiProperty({ type: [ProjectSymbolOutlineSwaggerDto] })
  outline!: ProjectSymbolOutlineSwaggerDto[];
}

export class LatexOutlineEntrySwaggerDto {
  @ApiProperty()
  level!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  line!: number;

  @ApiPropertyOptional({ type: String })
  file?: string;

  @ApiPropertyOptional({ type: String })
  label?: string;

  @ApiPropertyOptional({ type: Boolean })
  starred?: boolean;

  @ApiPropertyOptional({ type: String })
  shortTitle?: string;

  @ApiPropertyOptional({ type: () => [LatexOutlineEntrySwaggerDto] })
  children?: LatexOutlineEntrySwaggerDto[];
}

export class ProjectOutlineResponseDto {
  @ApiProperty({ type: String, nullable: true })
  rootDocPath!: string | null;

  @ApiProperty({ type: [LatexOutlineEntrySwaggerDto] })
  entries!: LatexOutlineEntrySwaggerDto[];

  @ApiProperty({ type: [LatexOutlineEntrySwaggerDto] })
  tree!: LatexOutlineEntrySwaggerDto[];
}

export class SerializedNodeResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty()
  spaceId!: string;

  @ApiProperty({ type: String, nullable: true })
  pageId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  parentId!: string | null;

  @ApiProperty({ enum: ['FOLDER', 'DOC', 'FILE'] })
  type!: 'FOLDER' | 'DOC' | 'FILE';

  @ApiProperty()
  name!: string;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  depth!: number;

  @ApiProperty({ type: String, nullable: true })
  docId!: string | null;

  @ApiProperty({ type: String, nullable: true })
  fileId!: string | null;

  @ApiProperty()
  isRootDoc!: boolean;

  @ApiProperty()
  sizeBytes!: number;

  @ApiProperty({ type: String, nullable: true })
  hash!: string | null;

  @ApiProperty({ type: Number, nullable: true })
  rev!: number | null;

  @ApiProperty()
  sortOrder!: number;

  @ApiProperty()
  createdAt!: string;

  @ApiProperty()
  updatedAt!: string;

  @ApiProperty({ type: () => [SerializedNodeResponseDto] })
  children!: SerializedNodeResponseDto[];
}

export class DeleteStructureNodeResponseDto {
  @ApiProperty()
  deletedCount!: number;

  @ApiProperty({ type: [SerializedNodeResponseDto] })
  nodes!: SerializedNodeResponseDto[];
}
