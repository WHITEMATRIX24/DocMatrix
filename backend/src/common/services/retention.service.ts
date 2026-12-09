import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service.js';
import { AuditLogService } from './audit-log.service.js';
import { AlertingService } from './alerting.service.js';
import { sanitizeSecretString } from '../security/log-sanitizer.js';

export function retentionDue(patient: { dateOfBirth: Date | null; createdAt: Date; lastVisit?: Date; legalHold?: boolean }, settings: { retentionAdult?: string; retentionMinor?: string }, now = new Date()): boolean {
  if (patient.legalHold || !patient.dateOfBirth || Number.isNaN(patient.dateOfBirth.getTime())) return false;
  const eighteenthBirthday = new Date(patient.dateOfBirth); eighteenthBirthday.setUTCFullYear(eighteenthBirthday.getUTCFullYear() + 18);
  const lastVisit = patient.lastVisit || patient.createdAt;
  const minorRecord = patient.createdAt < eighteenthBirthday;
  const years = minorRecord ? settings.retentionMinor || '25' : settings.retentionAdult || '7';
  if (years === 'indefinite') return false;
  const deadline = new Date(minorRecord ? patient.dateOfBirth : lastVisit);
  deadline.setUTCFullYear(deadline.getUTCFullYear() + Number(years));
  // Pediatric records must also satisfy the adult retention period after the last visit.
  const adultDeadline = new Date(lastVisit);
  if (settings.retentionAdult === 'indefinite') return false;
  adultDeadline.setUTCFullYear(adultDeadline.getUTCFullYear() + Number(settings.retentionAdult || '7'));
  return deadline <= now && adultDeadline <= now;
}

@Injectable()
export class RetentionService {
  private readonly logger = new Logger(RetentionService.name);
  private timer?: ReturnType<typeof setInterval>;
  private cursor: string | undefined;
  private running = false;
  constructor(
    private readonly db: PrismaService,
    private readonly audit: AuditLogService,
    @Optional() @Inject(AlertingService) private readonly alerting?: AlertingService,
  ) {}
  onModuleInit() { this.timer = setInterval(() => { void this.runBatch(); }, 60000); this.timer.unref(); }
  onModuleDestroy() { clearInterval(this.timer); }
  async runBatch() {
    if (this.running) return;
    this.running = true;
    try {
      const rows = await this.db.patient.findMany({ where: { isActive: true, legalHold: false }, take: 100,
        ...(this.cursor ? { cursor: { id: this.cursor }, skip: 1 } : {}), orderBy: { id: 'asc' },
        include: {
          clinic: { select: { extendedSettings: true } },
          appointments: { orderBy: { startTime: 'desc' }, take: 5, select: { startTime: true, status: true } },
          clinicalNotes: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true } },
          prescriptions: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true } },
          treatmentPlans: { orderBy: { updatedAt: 'desc' }, take: 20, select: { updatedAt: true, status: true } },
          odontograms: {
            orderBy: { updatedAt: 'desc' },
            take: 1,
            select: {
              updatedAt: true,
              lastExaminedAt: true,
              conditions: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true, diagnosedAt: true } },
              treatments: { orderBy: { updatedAt: 'desc' }, take: 20, select: { updatedAt: true, treatmentStatus: true } },
              histories: { orderBy: { changedAt: 'desc' }, take: 1, select: { changedAt: true } },
              periodontal: { orderBy: { recordedAt: 'desc' }, take: 1, select: { recordedAt: true } },
            },
          },
          documents: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true, createdAt: true } },
          toothConditions: { orderBy: { updatedAt: 'desc' }, take: 1, select: { updatedAt: true } },
        } });
      this.cursor = rows.length === 100 ? rows[rows.length - 1].id : undefined;
      const now = new Date();
      for (const patient of rows) {
        const pAny = patient as any;
        const latestOdontogram = pAny.odontograms?.[0];
        const hasFutureAppointment = (pAny.appointments || []).some(
          (a: any) =>
            a.startTime &&
            a.startTime.getTime() > now.getTime() &&
            !['CANCELLED', 'NO_SHOW'].includes(String(a.status)),
        );
        const hasPendingPlan = (pAny.treatmentPlans || []).some((tp: any) =>
          ['PROPOSED', 'ACCEPTED', 'IN_PROGRESS'].includes(String(tp.status)),
        );
        const hasPendingOdontogramTreatment = (latestOdontogram?.treatments || []).some((t: any) =>
          ['PLANNED', 'IN_PROGRESS'].includes(String(t.treatmentStatus)),
        );
        if (hasFutureAppointment || hasPendingPlan || hasPendingOdontogramTreatment) {
          continue;
        }

        const lastClinicalActivityAt = new Date(
          Math.max(
            patient.updatedAt.getTime(),
            pAny.appointments?.[0]?.startTime?.getTime() || 0,
            pAny.clinicalNotes?.[0]?.updatedAt?.getTime() || 0,
            pAny.prescriptions?.[0]?.updatedAt?.getTime() || 0,
            pAny.treatmentPlans?.[0]?.updatedAt?.getTime() || 0,
            latestOdontogram?.lastExaminedAt?.getTime() || 0,
            latestOdontogram?.updatedAt?.getTime() || 0,
            latestOdontogram?.conditions?.[0]?.updatedAt?.getTime() || 0,
            latestOdontogram?.conditions?.[0]?.diagnosedAt?.getTime() || 0,
            latestOdontogram?.treatments?.[0]?.updatedAt?.getTime() || 0,
            latestOdontogram?.histories?.[0]?.changedAt?.getTime() || 0,
            latestOdontogram?.periodontal?.[0]?.recordedAt?.getTime() || 0,
            pAny.documents?.[0]?.updatedAt?.getTime() || pAny.documents?.[0]?.createdAt?.getTime() || 0,
            pAny.toothConditions?.[0]?.updatedAt?.getTime() || 0,
          ),
        );
        if (!retentionDue({ ...patient, lastVisit: lastClinicalActivityAt }, (patient.clinic.extendedSettings || {}) as any, now)) continue;
        await this.db.$transaction(async tx => {
          const changed = await tx.patient.updateMany({ where: { id: patient.id, clinicId: patient.clinicId, legalHold: false, isActive: true, updatedAt: patient.updatedAt }, data: { isActive: false, retentionArchivedAt: new Date() } });
          if (changed.count) await tx.auditEvent.create({ data: { id: randomUUID(), clinicId: patient.clinicId, module: 'Security', action: 'RETENTION_ARCHIVED', actorName: 'Retention worker', actorRole: 'SYSTEM', description: 'Record archived under clinic retention policy; evidence preserved.', severity: 'info', outcome: 'SUCCESS', metadata: { patientId: patient.id } } });
        });
      }
    } catch (err: any) {
      this.logger.error('Retention worker failed; records were retained.');
      this.alerting?.emit({
        rule: 'RETENTION_WORKER_FAILED',
        severity: 'warning',
        title: 'Retention background worker failed',
        summary: `Retention batch failed safely without deleting records: ${sanitizeSecretString(err?.message || 'database error')}`,
        fingerprint: 'retention_worker_failed',
      });
    }
    finally { this.running = false; }
  }
}
