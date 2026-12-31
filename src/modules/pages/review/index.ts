/**
 * modules/pages/review/index.ts
 * Public entry point for the Pages Review, Comments & Track Changes module.
 */

export { REVIEW_EVENTS } from './review.events';
export {
  BatchResolveDto,
  ReviewCreateCommentDto,
  CreateSuggestionDto,
  ReplyDto,
  ResolveCommentDto,
  ReviewUpdateCommentDto,
} from './dto/review.dto';
export { UpdateReviewStatusDto } from './dto/status.dto';
export {
  REVIEW_STATUSES,
  type ReviewStatus,
  assertReviewTransitionAllowed,
  validateCommentLines,
  validateSuggestionRange,
} from './domain/review.policy';
export {
  ReviewBadRequestError,
  ReviewForbiddenError,
  ChangeNotFoundError,
  InvalidChangeError,
  InvalidReplyError,
  InvalidThreadError,
  PatchConflictError,
  ResolvedThreadError,
  StaleAnchorError,
  ThreadNotFoundError,
} from './domain/review.errors';
export {
  AnchorRelocator,
  LineSpanMatcher,
  SourceLineIndex,
} from './domain/anchor-relocator.domain';
export { LinePatcher } from './domain/patcher.domain';
export { CommentsService } from './services/comments.service';
export { SuggestionsService } from './services/suggestions.service';
export { ReviewStatusService } from './services/status.service';
export { ReviewModule } from './review.module';
