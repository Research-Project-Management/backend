import { Module } from '@nestjs/common';
import { PrismaModule } from '@/core';
import { AccessModule } from '@/modules/project/project/access';
import { ArchiveController } from './archive.controller';
import { ArchiveRepository } from './archive.repository';
import { ArchiveService } from './archive.service';

@Module({
  imports: [PrismaModule, AccessModule],
  controllers: [ArchiveController],
  providers: [ArchiveRepository, ArchiveService],
  exports: [ArchiveService, ArchiveRepository],
})
export class ArchiveModule {}
