import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { AccessModule } from '@/modules/project/project/access';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';
import { LabelRepository } from './label.repository';

@Module({
  imports: [PrismaModule, AccessModule],
  controllers: [LabelController],
  providers: [LabelService, LabelRepository],
  exports: [LabelService],
})
export class LabelModule {}
