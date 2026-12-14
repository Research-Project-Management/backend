import { Module } from '@nestjs/common';
import { StickyCacheInvalidationListener } from './listeners/sticky-cache-invalidation.listener';
import { StickyController } from './sticky.controller';
import { StickyService } from './sticky.service';
import { StickyRepository } from './sticky.repository';

@Module({
  controllers: [StickyController],
  providers: [StickyService, StickyRepository, StickyCacheInvalidationListener],
  exports: [StickyService],
})
export class StickyModule {}
