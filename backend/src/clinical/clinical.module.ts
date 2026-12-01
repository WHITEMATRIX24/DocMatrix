import { Module } from '@nestjs/common';
import { ClinicalController } from './clinical.controller.js';
import { ClinicalService } from './clinical.service.js';
import { OdontogramService } from './odontogram.service.js';
import { PrismaModule } from '../prisma/prisma.module.js';
import { StorageModule } from '../storage/storage.module.js';

@Module({
  imports: [PrismaModule, StorageModule],
  controllers: [ClinicalController],
  providers: [ClinicalService, OdontogramService],
  exports: [ClinicalService, OdontogramService],
})
export class ClinicalModule {}
