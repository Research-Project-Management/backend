import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RealtimeCoreModule } from '../../core/module';
import { ExperimentsRealtimeConfigService } from './config';
import { ExperimentsGateway } from './gateway';
import { ExperimentsWsGuard } from './guard';

@Module({
  imports: [ConfigModule, RealtimeCoreModule],
  providers: [
    ExperimentsRealtimeConfigService,
    ExperimentsWsGuard,
    ExperimentsGateway,
  ],
  exports: [
    ExperimentsRealtimeConfigService,
    ExperimentsWsGuard,
    ExperimentsGateway,
  ],
})
export class RealtimeExperimentsChannelModule {}
