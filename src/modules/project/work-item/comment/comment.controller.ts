import {
  Controller,
  Get,
  Post,
  Put,
  Delete,
  Param,
  Body,
  UseGuards,
  HttpStatus,
} from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { ApiEnvelopeResponse } from '@/core';
import { CommentService } from './comment.service';
import {
  WorkItemCreateCommentDto,
  WorkItemUpdateCommentDto,
  AddReplyDto,
  ReactCommentDto,
} from './dto/comment.dto';
import {
  CommentDetailResponseDto,
  WorkItemCommentListResponseDto,
  DeleteCommentResponseDto,
} from './dto/comment-response.dto';
import { JwtAuthGuard } from '@/modules/identity/auth';
import { CurrentUser } from '@/modules/identity/auth';
import {
  AuthzGuard,
  Permission,
  RequirePermission,
} from '@/modules/identity/authz';

@ApiTags('Work Items')
@ApiBearerAuth('JWT-auth')
@Controller('api/v1')
@UseGuards(JwtAuthGuard, AuthzGuard)
export class CommentController {
  constructor(private readonly commentService: CommentService) {}

  @Get('work-items/:workItemId/comments')
  @RequirePermission(Permission.COMMENT_READ)
  @ApiOperation({ summary: 'Get all comments for a work item' })
  @ApiEnvelopeResponse(WorkItemCommentListResponseDto, {
    description: 'Work item comments list',
  })
  async getComments(@Param('workItemId') workItemId: string) {
    return this.commentService.getComments(workItemId);
  }

  @Post('work-items/:workItemId/comments')
  @RequirePermission(Permission.COMMENT_CREATE)
  @ApiOperation({ summary: 'Add a comment to a work item' })
  @ApiEnvelopeResponse(CommentDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Comment created',
  })
  async createComment(
    @Param('workItemId') workItemId: string,
    @CurrentUser('id') userId: string,
    @Body() createCommentDto: WorkItemCreateCommentDto,
  ) {
    return this.commentService.createComment(
      workItemId,
      userId,
      createCommentDto,
    );
  }

  @Put('work-items/comments/:commentId')
  @RequirePermission(Permission.COMMENT_UPDATE_OWN)
  @ApiOperation({ summary: 'Update a WorkItem comment' })
  @ApiEnvelopeResponse(CommentDetailResponseDto, {
    description: 'Comment updated',
  })
  async updateComment(
    @Param('commentId') commentId: string,
    @CurrentUser('id') userId: string,
    @Body() updateCommentDto: WorkItemUpdateCommentDto,
  ) {
    return this.commentService.updateComment(
      commentId,
      userId,
      updateCommentDto,
    );
  }

  @Delete('work-items/comments/:commentId')
  @RequirePermission(Permission.COMMENT_DELETE_OWN)
  @ApiOperation({ summary: 'Delete a WorkItem comment' })
  @ApiEnvelopeResponse(DeleteCommentResponseDto, {
    description: 'Comment deleted',
  })
  async deleteComment(
    @Param('commentId') commentId: string,
    @CurrentUser('id') userId: string,
  ) {
    return this.commentService.deleteComment(commentId, userId);
  }

  @Post('work-items/comments/:commentId/replies')
  @RequirePermission(Permission.COMMENT_CREATE)
  @ApiOperation({ summary: 'Reply to a WorkItem comment' })
  @ApiEnvelopeResponse(CommentDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Reply added to comment',
  })
  async addReply(
    @Param('commentId') commentId: string,
    @CurrentUser('id') userId: string,
    @Body() addReplyDto: AddReplyDto,
  ) {
    return this.commentService.addReply(commentId, userId, addReplyDto);
  }

  @Post('work-items/comments/:commentId/reactions')
  @RequirePermission(Permission.COMMENT_CREATE)
  @ApiOperation({ summary: 'React to a WorkItem comment with emoji' })
  @ApiEnvelopeResponse(CommentDetailResponseDto, {
    status: HttpStatus.CREATED,
    description: 'Reaction toggled on comment',
  })
  async reactToComment(
    @Param('commentId') commentId: string,
    @CurrentUser('id') userId: string,
    @Body() reactCommentDto: ReactCommentDto,
  ) {
    return this.commentService.reactToComment(
      commentId,
      userId,
      reactCommentDto,
    );
  }
}
