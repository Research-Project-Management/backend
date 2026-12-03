import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { RealtimeCoreModule } from '../../core/module';
import { CallRealtimeConfigService } from './config';
import { CallGateway } from './gateway';

@Module({
  imports: [ConfigModule, RealtimeCoreModule],
  providers: [CallRealtimeConfigService, CallGateway],
  exports: [CallRealtimeConfigService, CallGateway],
})
export class RealtimeCallChannelModule {}
