import { Module } from '@nestjs/common';
import { CoreModule } from './project/core/core.module';
import { StateModule } from './project/state/state.module';
import { MemberModule } from './project/member/member.module';
import { InvitationModule } from './project/invitation/invitation.module';
import { ProjectUpdateModule } from './insight/status-update/status-update.module';
import { AuthzModule } from '@/modules/identity/authz';
import { ArchiveModule } from './project/archive/archive.module';
import { WorkItemModule } from './work-item';
import { StickyModule } from './personal/sticky/sticky.module';
import { AnalyticsModule } from './insight/analytics/analytics.module';
import { OverviewModule } from './insight/overview/overview.module';
import { YourWorkModule } from './personal/your-work/your-work.module';
import { DraftModule } from './draft/draft.module';
import { ActivityModule } from './insight/activity/activity.module';
import { ChatModule } from './chat/chat.module';
import { CallModule } from './call/call.module';
import { MilestoneModule } from './milestone/milestone.module';
import { CloseoutModule } from './project/closeout/closeout.module';

@Module({
  imports: [
    AuthzModule,
    CoreModule,
    StateModule,
    MemberModule,
    InvitationModule,
    ProjectUpdateModule,
    ArchiveModule,
    WorkItemModule,
    MilestoneModule,
    CloseoutModule,
    StickyModule,
    AnalyticsModule,
    OverviewModule,
    YourWorkModule,
    DraftModule,
    ActivityModule,
    ChatModule,
    CallModule,
  ],
  exports: [
    AuthzModule,
    CoreModule,
    StateModule,
    MemberModule,
    InvitationModule,
    ProjectUpdateModule,
    ArchiveModule,
    WorkItemModule,
    MilestoneModule,
    CloseoutModule,
    StickyModule,
    AnalyticsModule,
    OverviewModule,
    YourWorkModule,
    DraftModule,
    ActivityModule,
    ChatModule,
    CallModule,
  ],
})
export class ProjectModule {}
