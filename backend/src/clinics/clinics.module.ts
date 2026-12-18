import { ClinicExportService } from './clinic-export.service.js';
import { StorageModule } from '../storage/storage.module.js';
import { Module } from '@nestjs/common';
import { ClinicsService } from './clinics.service.js';
import { ClinicsController } from './clinics.controller.js';
import { BranchesController } from './branches.controller.js';
import { BranchesService } from './branches.service.js';

@Module({
  imports: [StorageModule],
  controllers: [BranchesController, ClinicsController],
  providers: [ClinicsService, ClinicExportService, BranchesService],
  exports: [ClinicsService],
})
export class ClinicsModule {}

