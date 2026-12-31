import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

const REVIEW_STATUSES = [
  'draft',
  'in_review',
  'changes_requested',
  'approved',
  'submitted',
  'locked',
] as const;

export class ReviewAuthorResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ example: 'Collaborator' })
  name!: string;

  @ApiPropertyOptional({ type: String })
  avatar?: string;

  @ApiPropertyOptional({ type: String })
  email?: string;
}

export class CommentReplyResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty({ type: ReviewAuthorResponseDto })
  author!: ReviewAuthorResponseDto;

  @ApiProperty()
  content!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;
}

export class CommentResponseDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  page!: string;

  @ApiProperty()
  projectPageId!: string;

  @ApiPropertyOptional({ type: String })
  docId?: string;

  @ApiProperty({ type: ReviewAuthorResponseDto })
  author!: ReviewAuthorResponseDto;

  @ApiProperty()
  content!: string;

  @ApiProperty({ type: Number })
  line!: number;

  @ApiProperty({ type: Number })
  lineEnd!: number;

  @ApiPropertyOptional({ type: String, description: 'Base64 anchor' })
  anchorStart?: string;

  @ApiPropertyOptional({ type: String, description: 'Base64 anchor' })
  anchorEnd?: string;

  @ApiPropertyOptional({ type: Number })
  baseDocRev?: number;

  @ApiProperty({ enum: ['open', 'resolved'] })
  status!: string;

  @ApiProperty({ type: [CommentReplyResponseDto] })
  replies!: CommentReplyResponseDto[];

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class ReviewCommentListResponseDto {
  @ApiProperty({ type: [CommentResponseDto] })
  comments!: CommentResponseDto[];

  @ApiPropertyOptional({
    type: String,
    nullable: true,
    description: 'Present only for paginated requests',
  })
  nextCursor?: string | null;

  @ApiPropertyOptional({
    type: Boolean,
    description: 'Present only for paginated requests',
  })
  hasMore?: boolean;
}

export class CommentMutationResponseDto {
  @ApiProperty({ type: CommentResponseDto })
  comment!: CommentResponseDto;
}

export class CommentDeleteResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;
}

export class ReplyDeleteResponseDto {
  @ApiProperty({ example: true })
  success!: boolean;

  @ApiProperty({ type: CommentResponseDto, nullable: true })
  comment!: CommentResponseDto | null;
}

export class SuggestionResponseDto {
  @ApiProperty()
  id!: string;

  @ApiPropertyOptional({ type: String })
  groupId?: string;

  @ApiProperty()
  pageId!: string;

  @ApiProperty()
  page!: string;

  @ApiProperty()
  projectPageId!: string;

  @ApiProperty()
  authorId!: string;

  @ApiProperty({ type: ReviewAuthorResponseDto })
  author!: ReviewAuthorResponseDto;

  @ApiProperty({ enum: ['insert', 'delete'] })
  type!: string;

  @ApiProperty()
  originalText!: string;

  @ApiProperty()
  suggestedText!: string;

  @ApiProperty()
  text!: string;

  @ApiProperty({ type: Number })
  fromLine!: number;

  @ApiProperty({ type: Number })
  fromColumn!: number;

  @ApiProperty({ type: Number })
  toLine!: number;

  @ApiProperty({ type: Number })
  toColumn!: number;

  @ApiPropertyOptional({ type: String, description: 'Base64 anchor' })
  anchorStart?: string;

  @ApiPropertyOptional({ type: String, description: 'Base64 anchor' })
  anchorEnd?: string;

  @ApiPropertyOptional({ type: Number })
  baseDocRev?: number;

  @ApiPropertyOptional({ type: String, nullable: true })
  description?: string | null;

  @ApiProperty({ enum: ['pending', 'accepted', 'rejected'] })
  status!: string;

  @ApiPropertyOptional({ type: String, nullable: true })
  resolvedById?: string | null;

  @ApiPropertyOptional({ type: String, nullable: true, format: 'date-time' })
  resolvedAt?: string | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt!: string;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt!: string;
}

export class SuggestionListResponseDto {
  @ApiProperty({ type: [SuggestionResponseDto] })
  suggestions!: SuggestionResponseDto[];
}

export class SuggestionCreateResponseDto {
  @ApiProperty({ type: SuggestionResponseDto })
  suggestion!: SuggestionResponseDto;
}

export class ResolvedPageSummaryDto {
  @ApiProperty()
  id!: string;

  @ApiProperty()
  content!: string;

  @ApiProperty({ type: Number })
  version!: number;

  @ApiProperty({ type: Number })
  rev!: number;

  @ApiProperty()
  projectId!: string;
}

export class SuggestionResolveResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;

  @ApiProperty({ type: SuggestionResponseDto })
  suggestion!: SuggestionResponseDto;

  @ApiPropertyOptional({ type: [String] })
  resolvedIds?: string[];

  @ApiPropertyOptional({ type: ResolvedPageSummaryDto })
  page?: ResolvedPageSummaryDto;
}

export class SuggestionBatchResolveResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;

  @ApiProperty()
  action!: string;

  @ApiProperty({ type: Number })
  resolvedCount!: number;

  @ApiProperty({ type: [String] })
  skippedIds!: string[];

  @ApiProperty({ type: Number })
  acceptedCount!: number;

  @ApiProperty({ type: Number })
  rejectedCount!: number;
}

export class ReviewRoundResponseDto {
  @ApiProperty({ enum: REVIEW_STATUSES })
  status!: string;

  @ApiPropertyOptional({ type: Number })
  roundNumber?: number;

  @ApiPropertyOptional({ type: String })
  requestedById?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  requestedAt?: string;

  @ApiPropertyOptional({ type: String })
  verdictById?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  verdictAt?: string;

  @ApiPropertyOptional({ type: String })
  notes?: string;

  @ApiPropertyOptional({ type: String, format: 'date-time' })
  deadline?: string;
}

export class ReviewStatusResponseDto {
  @ApiProperty({ example: true })
  ok!: boolean;

  @ApiProperty()
  docId!: string;

  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: ReviewRoundResponseDto })
  review!: ReviewRoundResponseDto;
}

export class ReviewCountsResponseDto {
  @ApiProperty({ type: Number })
  openCommentsCount!: number;

  @ApiProperty({ type: Number })
  resolvedCommentsCount!: number;

  @ApiProperty({ type: Number })
  pendingSuggestionsCount!: number;

  @ApiProperty({ type: Number })
  acceptedSuggestionsCount!: number;

  @ApiProperty({ type: Number })
  rejectedSuggestionsCount!: number;

  @ApiProperty({ type: Number })
  totalVisibleCount!: number;

  @ApiProperty({ type: Number })
  totalResolvedCount!: number;
}

export class ReviewOverviewFileResponseDto {
  @ApiProperty()
  docId!: string;

  @ApiProperty()
  fileId!: string;

  @ApiProperty()
  title!: string;

  @ApiProperty()
  path!: string;

  @ApiProperty()
  isRootDoc!: boolean;

  @ApiProperty({ enum: REVIEW_STATUSES })
  reviewStatus!: string;

  @ApiProperty({ type: [CommentResponseDto] })
  comments!: CommentResponseDto[];

  @ApiProperty({ type: [SuggestionResponseDto] })
  suggestions!: SuggestionResponseDto[];

  @ApiProperty({ type: ReviewCountsResponseDto })
  counts!: ReviewCountsResponseDto;
}

export class ReviewOverviewResponseDto {
  @ApiProperty()
  projectId!: string;

  @ApiProperty({ type: [ReviewOverviewFileResponseDto] })
  files!: ReviewOverviewFileResponseDto[];

  @ApiProperty({ type: ReviewCountsResponseDto })
  totals!: ReviewCountsResponseDto;
}
