import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

export class IntegrationStatusResponseDto {
  @ApiProperty({ enum: ['zotero', 'mendeley', 'orcid', 'github'] })
  provider!: string;
  @ApiProperty() name!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ enum: ['reference', 'identity', 'git'] })
  category!: 'reference' | 'identity' | 'git';
  @ApiProperty() status!: string;
  @ApiPropertyOptional({ type: String, nullable: true })
  accountName?: string | null;
  @ApiPropertyOptional({ type: String, nullable: true })
  accountEmail?: string | null;
  @ApiPropertyOptional({ type: Date, nullable: true })
  lastSyncedAt?: Date | null;
  @ApiPropertyOptional({ type: Date, nullable: true })
  connectedAt?: Date | null;
  @ApiProperty() needsReconnect!: boolean;
}

export class RemoteCollectionResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ type: Number }) itemCount!: number;
  @ApiPropertyOptional({ type: String, nullable: true })
  parentCollectionId?: string | null;
}

export class GithubRepoCreatedResponseDto {
  @ApiProperty() fullName!: string;
  @ApiProperty() htmlUrl!: string;
  @ApiProperty() defaultBranch!: string;
}

export class GithubLinkSummaryResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty({ type: Date, nullable: true })
  lastSyncedAt!: Date | null;
}

export class GithubPageLinkStatusResponseDto {
  @ApiProperty() isConnected!: boolean;
  @ApiProperty({ type: String, nullable: true })
  accountName!: string | null;
  @ApiProperty({ type: () => GithubLinkSummaryResponseDto, nullable: true })
  link!: GithubLinkSummaryResponseDto | null;
}

export class GithubPageLinkedResponseDto {
  @ApiProperty() linkId!: string;
  @ApiProperty() pageId!: string;
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty({ type: Date, nullable: true })
  lastSyncedAt!: Date | null;
}

export class GithubRepoFilesResponseDto {
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty() commitSha!: string;
  @ApiProperty({ type: [String] }) files!: string[];
}

export class GithubRepoFileContentResponseDto {
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty() commitSha!: string;
  @ApiProperty() path!: string;
  @ApiProperty() content!: string;
  @ApiProperty() url!: string;
}

export class GithubPushResponseDto {
  @ApiProperty() success!: boolean;
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty() commitSha!: string;
  @ApiProperty() commitUrl!: string;
  @ApiProperty({ type: Number }) fileCount!: number;
  @ApiProperty({ type: Date }) syncedAt!: Date;
}

export class IntegrationImportSummaryResponseDto {
  @ApiProperty() pageId!: string;
  @ApiProperty() projectId!: string;
  @ApiProperty() rootDocId!: string;
  @ApiProperty({ type: String, nullable: true })
  rootDocPath!: string | null;
  @ApiProperty() title!: string;
  @ApiProperty({ type: Number }) totalEntries!: number;
  @ApiProperty({ type: Number }) totalDocs!: number;
  @ApiProperty({ type: Number }) totalFiles!: number;
  @ApiProperty({ type: Number }) totalFolders!: number;
  @ApiProperty({ type: [String] }) skippedFiles!: string[];
}

export class GithubPullResponseDto {
  @ApiProperty() success!: boolean;
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty({ type: Number }) filesImported!: number;
  @ApiProperty({ type: Date }) syncedAt!: Date;
  @ApiProperty({ type: () => IntegrationImportSummaryResponseDto })
  summary!: IntegrationImportSummaryResponseDto;
}

export class GithubImportResponseDto {
  @ApiProperty() success!: boolean;
  @ApiProperty() pageId!: string;
  @ApiProperty() rootDocId!: string;
  @ApiProperty({ type: String, nullable: true })
  rootDocPath!: string | null;
  @ApiProperty() spaceId!: string;
  @ApiProperty() isPersonal!: boolean;
  @ApiProperty({ type: Number }) importedCount!: number;
  @ApiProperty({ type: Number }) filesImported!: number;
  @ApiProperty() commitSha!: string;
  @ApiProperty() repoFullName!: string;
  @ApiProperty() branch!: string;
  @ApiProperty() title!: string;
  @ApiProperty({ type: Date }) syncedAt!: Date;
  @ApiProperty({ type: () => IntegrationImportSummaryResponseDto })
  summary!: IntegrationImportSummaryResponseDto;
}

export class OAuthInitiationResponseDto {
  @ApiProperty() authUrl!: string;
  @ApiProperty() state!: string;
  @ApiPropertyOptional({ type: String }) requestTokenSecret?: string;
}

export class IntegrationSyncResponseDto {
  @ApiProperty() linkId!: string;
  @ApiProperty() collectionId!: string;
  @ApiProperty() collectionName!: string;
  @ApiProperty() targetBibFile!: string;
  @ApiProperty({ type: Date }) syncedAt!: Date;
  @ApiProperty({ type: Number }) bibtexLength!: number;
}

export class ZoteroConnectResponseDto {
  @ApiProperty() success!: boolean;
  @ApiProperty() accountName!: string;
}

export class CollectionBibtexResponseDto {
  @ApiProperty({ enum: ['zotero', 'mendeley', 'orcid', 'github'] })
  provider!: string;
  @ApiProperty() collectionId!: string;
  @ApiProperty() bibtex!: string;
  @ApiProperty({ type: Date }) syncedAt!: Date;
}
