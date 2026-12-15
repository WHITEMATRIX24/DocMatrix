import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { MetricsService } from './common/services/metrics.service.js';
import { AppController } from './app.controller.js';
import { AppService } from './app.service.js';
import { PrismaModule } from './prisma/prisma.module.js';
import { AuthModule } from './auth/auth.module.js';
import { ClinicsModule } from './clinics/clinics.module.js';
import { PatientsModule } from './patients/patients.module.js';
import { AppointmentsModule } from './appointments/appointments.module.js';
import { PlansModule } from './plans/plans.module.js';
import { SubscriptionsModule } from './subscriptions/subscriptions.module.js';
import { ClinicalModule } from './clinical/clinical.module.js';
import { InventoryModule } from './inventory/inventory.module.js';
import { EnquiriesModule } from './enquiries/enquiries.module.js';
import { PrescriptionsModule } from './prescriptions/prescriptions.module.js';
import { ClinicalNotesModule } from './clinical-notes/clinical-notes.module.js';
import { TreatmentPlansModule } from './treatment-plans/treatment-plans.module.js';
import { BillingModule } from './billing/billing.module.js';
import { StorageModule } from './storage/storage.module.js';
import { ReportsModule } from './reports/reports.module.js';
import { CommonModule } from './common/common.module.js';
import { PlatformAdminModule } from './platform-admin/platform-admin.module.js';
import { AbdmModule } from './abdm/abdm.module.js';
import { HealthModule } from './health/health.module.js';

@Module({
  imports: [
    CommonModule,
    HealthModule,
    PlatformAdminModule,
    PrismaModule,
    AuthModule,
    ClinicsModule,
    PatientsModule,
    AppointmentsModule,
    PlansModule,
    SubscriptionsModule,
    ClinicalModule,
    InventoryModule,
    EnquiriesModule,
    PrescriptionsModule,
    ClinicalNotesModule,
    TreatmentPlansModule,
    BillingModule,
    StorageModule,
    ReportsModule,
    AbdmModule,
  ],
  controllers: [AppController],
  providers: [AppService],
})
export class AppModule implements NestModule {
  constructor(private readonly metrics: MetricsService) {}

  configure(consumer: MiddlewareConsumer) {
    consumer
      .apply((req: Request, res: Response, next: NextFunction) => {
        if (req.path === '/health/metrics') {
          return next();
        }
        const started = performance.now();
        this.metrics.requestStarted();
        res.once('finish', () => {
          this.metrics.requestFinished(res.statusCode || 200, performance.now() - started);
        });
        next();
      })
      .forRoutes('*');
  }
}
