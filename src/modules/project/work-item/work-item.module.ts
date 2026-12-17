import { Module } from '@nestjs/common';
import { WorkItemCacheInvalidationListener } from './common/listeners/work-item-cache-invalidation.listener';
import { CoreModule } from './core/core.module';

import { LabelModule } from './label/label.module';
import { CommentModule } from './comment/comment.module';
import { StateModule } from './state/state.module';
import { AssignmentModule } from './assignment/assignment.module';
import { RelationModule } from './relation/relation.module';
import { HistoryModule } from './history/history.module';
import { AttachmentModule } from './attachment/attachment.module';
import { ApprovalModule } from './approval/approval.module';

@Module({
  imports: [
    CoreModule,
    LabelModule,
    CommentModule,
    StateModule,
    AssignmentModule,
    RelationModule,
    HistoryModule,
    AttachmentModule,
    ApprovalModule,
  ],
  providers: [WorkItemCacheInvalidationListener],
  exports: [
    CoreModule,
    LabelModule,
    CommentModule,
    StateModule,
    AssignmentModule,
    RelationModule,
    HistoryModule,
    AttachmentModule,
    ApprovalModule,
  ],
})
export class WorkItemModule {}
