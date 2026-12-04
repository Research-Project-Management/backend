/**
 * spelling/spelling.module.ts
 * NestJS Module for Pages Spelling & Custom Project Dictionary.
 */

import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { SpellingController } from './spelling.controller';
import { SpellingService } from './spelling.service';
import { SpellingRepository } from './repositories/spelling.repository';
import { SpellingEngine } from './domain/spelling.engine';
import { FsDictionaryLoader } from './adapters/dictionary.loader';

@Module({
  imports: [PrismaModule],
  controllers: [SpellingController],
  providers: [
    SpellingService,
    SpellingRepository,
    {
      provide: SpellingEngine,
      useFactory: () => new SpellingEngine(new FsDictionaryLoader()),
    },
  ],
  exports: [SpellingService],
})
export class SpellingModule {}
