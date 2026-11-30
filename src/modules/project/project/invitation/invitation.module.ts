import { Module } from '@nestjs/common';
import { InvitationController } from './invitation.controller';
import { InvitationService } from './invitation.service';
import { InvitationRepository } from './invitation.repository';
import { VerifiedEmailGuard } from '@/modules/identity/auth';
import { AccessModule } from '../access/access.module';

@Module({
  imports: [AccessModule],
  controllers: [InvitationController],
  providers: [InvitationService, InvitationRepository, VerifiedEmailGuard],
  exports: [InvitationService, InvitationRepository],
})
export class InvitationModule {}
