import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { AuthzModule } from '@/modules/identity/authz';
import { LabelController } from './label.controller';
import { LabelService } from './label.service';
import { LabelRepository } from './label.repository';

@Module({
  imports: [PrismaModule, AuthzModule],
  controllers: [LabelController],
  providers: [LabelService, LabelRepository],
  exports: [LabelService],
})
export class LabelModule {}
