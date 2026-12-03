import { Module } from '@nestjs/common';
import { CoreModule } from './project/core/core.module';
import { StateModule } from './project/state/state.module';
import { MemberModule } from './project/member/member.module';
import { InvitationModule } from './project/invitation/invitation.module';
import { StatusUpdateModule } from './insight/status-update/status-update.module';
import { AccessModule } from './project/access/access.module';
import { ArchiveModule } from './project/archive/archive.module';
import { WorkItemModule } from './work-item';
import { StickyModule } from './personal/sticky/sticky.module';
import { AnalyticsModule } from './insight/analytics/analytics.module';
import { OverviewModule } from './insight/overview/overview.module';
import { YourWorkModule } from './personal/your-work/your-work.module';
import { ActivityModule } from './insight/activity/activity.module';
import { ChatModule } from './chat/chat.module';
import { CallModule } from './call/call.module';
import { MilestoneModule } from './milestone/milestone.module';

@Module({
  imports: [
    AccessModule,
    CoreModule,
    StateModule,
    MemberModule,
    InvitationModule,
    StatusUpdateModule,
    ArchiveModule,
    WorkItemModule,
    MilestoneModule,
    StickyModule,
    AnalyticsModule,
    OverviewModule,
    YourWorkModule,
    ActivityModule,
    ChatModule,
    CallModule,
  ],
  exports: [
    AccessModule,
    CoreModule,
    StateModule,
    MemberModule,
    InvitationModule,
    StatusUpdateModule,
    ArchiveModule,
    WorkItemModule,
    MilestoneModule,
    StickyModule,
    AnalyticsModule,
    OverviewModule,
    YourWorkModule,
    ActivityModule,
    ChatModule,
    CallModule,
  ],
})
export class ProjectModule {}
