import { isSurgicalProcedure, surgeryConsentPolicy } from '../common/clinical-governance.js';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { practitionerWhere } from '../common/practitioner.policy.js';
import { lockTenantRecord } from '../common/transaction-locks.js';
import {
  BadRequestException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import {
  CreateTreatmentPlanDto,
  CreateTreatmentPlanStageDto,
} from './dto/create-treatment-plan.dto.js';
import { UpdateTreatmentPlanDto } from './dto/update-treatment-plan.dto.js';
import { RecordAcceptanceDto } from './dto/record-acceptance.dto.js';
import { RecordRejectionDto } from './dto/record-rejection.dto.js';
import { UpdatePlanStatusDto } from './dto/update-plan-status.dto.js';
import { UpdatePlanItemDto } from './dto/update-plan-item.dto.js';
import { TreatmentPlanQueryDto } from './dto/treatment-plan-query.dto.js';
import { ImportLegacyPlansDto } from './dto/import-legacy-plan.dto.js';
import {
  AcceptanceMethod,
  Prisma,
  TreatmentPlanItemStatus,
  TreatmentPlanStatus,
  TreatmentStageStatus,
} from '@prisma/client';

// Standard FDI tooth numbering ranges
const VALID_FDI_TEETH = new Set([
  // Permanent teeth
  11, 12, 13, 14, 15, 16, 17, 18,
  21, 22, 23, 24, 25, 26, 27, 28,
  31, 32, 33, 34, 35, 36, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48,
  // Primary / Deciduous teeth
  51, 52, 53, 54, 55,
  61, 62, 63, 64, 65,
  71, 72, 73, 74, 75,
  81, 82, 83, 84, 85,
]);

// Interactive transaction configuration for distributed cloud databases (e.g. Neon)
const TX_OPTIONS = { maxWait: 10000, timeout: 20000 };

@Injectable()
export class TreatmentPlansService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Optional() @Inject(AuditLogService) private readonly auditLogService?: AuditLogService,
  ) {}

  private recordPlanAudit(
    clinicId: string,
    currentUser: AuthenticatedUser,
    action: string,
    description: string,
    outcome: 'SUCCESS' | 'BLOCKED' | 'FAILURE' = 'SUCCESS',
    metadata?: Record<string, any>,
  ): void {
    try {
      this.auditLogService?.recordEvent({
        clinicId,
        module: 'Clinical',
        action,
        actorId: currentUser.id,
        actorName:
          currentUser.fullName ||
          (currentUser as any).name ||
          currentUser.email ||
          'Authorized Staff',
        actorRole: currentUser.role,
        description,
        severity: outcome === 'BLOCKED' ? 'warn' : 'info',
        outcome,
        metadata,
      });
    } catch {
      /* non-fatal audit logging failure */
    }
  }

  private validateStagesAndProcedures(stages?: CreateTreatmentPlanStageDto[]): void {
    if (!stages || stages.length === 0) {
      throw new BadRequestException(
        'A treatment plan must contain at least one clinical stage.',
      );
    }

    const seenStageNumbers = new Set<number>();
    for (const stage of stages) {
      if (seenStageNumbers.has(stage.stageNumber)) {
        throw new BadRequestException(
          `Duplicate stage number '${stage.stageNumber}' in treatment plan.`,
        );
      }
      seenStageNumbers.add(stage.stageNumber);

      if (!stage.name || !stage.name.trim()) {
        throw new BadRequestException(
          `Stage #${stage.stageNumber} must have a valid stage name.`,
        );
      }
      if (!Array.isArray(stage.items) || stage.items.length === 0) {
        throw new BadRequestException(
          `Stage #${stage.stageNumber} (${stage.name.trim()}) must include at least one procedure.`,
        );
      }

      const seenProcedures = new Set<string>();
      for (const item of stage.items) {
        if (!item.procedureName || !item.procedureName.trim()) {
          throw new BadRequestException(
            `Each procedure in Stage #${stage.stageNumber} must specify a procedure name.`,
          );
        }
        if (!item.category || !item.category.trim()) {
          throw new BadRequestException(
            `Procedure '${item.procedureName.trim()}' in Stage #${stage.stageNumber} must specify a category.`,
          );
        }

        const dupKey = [
          item.procedureName.trim().toLowerCase(),
          (item.toothNumber || '').trim().toLowerCase(),
          (item.surface || '').trim().toUpperCase(),
        ].join('|');

        if (seenProcedures.has(dupKey)) {
          throw new BadRequestException(
            `Duplicate procedure '${item.procedureName.trim()}' in Stage #${stage.stageNumber}. Increase quantity or differentiate tooth/surface.`,
          );
        }
        seenProcedures.add(dupKey);
      }
    }
  }

  private async assertSurgicalPlanConsent(
    tx: Prisma.TransactionClient,
    clinicId: string,
    currentUser: AuthenticatedUser,
    plan: { id: string; planNumber?: string; patientId: string },
    items: Array<{
      procedureCode?: string | null;
      procedureName?: string | null;
      category?: string | null;
      status?: string | null;
    }>,
    phase: 'IN_PROGRESS' | 'COMPLETED',
  ): Promise<void> {
    const activeItems = items.filter((i) => i.status !== TreatmentPlanItemStatus.CANCELLED);
    for (const item of activeItems) {
      if (!isSurgicalProcedure(item)) continue;
      try {
        await surgeryConsentPolicy(
          tx,
          clinicId,
          plan.patientId,
          { ...item, treatmentPlanId: plan.id },
          phase,
        );
      } catch (err) {
        this.recordPlanAudit(
          clinicId,
          currentUser,
          'TREATMENT_PLAN_SURGICAL_CONSENT_BLOCKED',
          `Blocked ${phase} on surgical treatment plan ${plan.planNumber || plan.id} (${item.procedureName || 'surgery'}): signed consent missing or invalid`,
          'BLOCKED',
          {
            treatmentPlanId: plan.id,
            planNumber: plan.planNumber,
            patientId: plan.patientId,
            procedureName: item.procedureName,
            phase,
          },
        );
        throw err;
      }
    }
  }

  /**
   * Practitioner permission guard: DOCTOR, ADMIN, ORGANIZATION_ADMIN, or BRANCH_ADMIN required for clinical planning.
   */
  private assertAuthorizedPractitioner(user: AuthenticatedUser): void {
    const role = (user.role || '').toUpperCase();
    if (
      role !== 'DOCTOR' &&
      role !== 'ADMIN' &&
      role !== 'ORGANIZATION_ADMIN' &&
      role !== 'BRANCH_ADMIN'
    ) {
      throw new ForbiddenException(
        'Unauthorized: Only dentists (DOCTOR) or clinic administrators can author, revise, or change treatment plans.',
      );
    }
  }

  /**
   * Concurrency-safe atomic plan number allocation using ClinicSequence.
   */
  private async allocatePlanNumber(
    tx: Prisma.TransactionClient,
    clinicId: string,
  ): Promise<string> {
    const rows = await tx.$queryRaw<{ assignedValue: number }[]>`
      INSERT INTO "ClinicSequence" ("id", "clinicId", "sequenceType", "currentValue", "updatedAt")
      VALUES (gen_random_uuid(), ${clinicId}, 'TREATMENT_PLAN', 1001, NOW())
      ON CONFLICT ("clinicId", "sequenceType")
      DO UPDATE SET "currentValue" = "ClinicSequence"."currentValue" + 1, "updatedAt" = NOW()
      RETURNING "currentValue" AS "assignedValue";
    `;

    const assigned = rows[0]?.assignedValue ?? 1001;
    return `TP-${assigned}`;
  }

  /**
   * Validate FDI tooth numbers and dental surfaces.
   */
  validateToothAndSurface(toothNumber?: string, surface?: string): void {
    if (toothNumber && toothNumber.trim()) {
      const parts = toothNumber
        .split(/[,;\s]+/)
        .map((p) => p.trim())
        .filter(Boolean);

      for (const part of parts) {
        // If it's a number, ensure it conforms to FDI
        const num = parseInt(part, 10);
        if (!isNaN(num) && !VALID_FDI_TEETH.has(num)) {
          // If not in the FDI set and not descriptive (like Q1, Full, Arch)
          if (!part.toLowerCase().includes('q') && !part.toLowerCase().includes('arch')) {
            throw new BadRequestException(
              `Invalid FDI tooth number: '${part}'. Tooth numbers must adhere to FDI 2-digit notation (e.g. 11-18, 21-28, 31-38, 41-48, 51-85).`,
            );
          }
        }
      }
    }

    if (surface && surface.trim()) {
      const validSurfaces = new Set(['M', 'O', 'D', 'B', 'L', 'I', 'V', 'P']);
      const upper = surface.toUpperCase().trim();
      for (const ch of upper) {
        if (!validSurfaces.has(ch) && ch !== '-' && ch !== '/' && ch !== ' ') {
          throw new BadRequestException(
            `Invalid dental surface descriptor: '${surface}'. Allowed surfaces: M, O, D, B, L, I, V, P.`,
          );
        }
      }
    }
  }

  /**
   * Calculate exact decimal financial breakdowns authoritatively.
   */
  private calculateStageAndPlanTotals(
    stages: CreateTreatmentPlanStageDto[],
    taxRatePercentage = 0,
  ) {
    let planSubtotal = new Prisma.Decimal(0);
    let planTotalDiscount = new Prisma.Decimal(0);

    const calculatedStages = stages.map((stage) => {
      let stageCost = new Prisma.Decimal(0);

      const items = stage.items.map((item) => {
        this.validateToothAndSurface(item.toothNumber, item.surface);

        if (item.unitFee !== undefined && item.unitFee < 0) {
          throw new BadRequestException(
            `Unit fee cannot be negative for procedure '${item.procedureName}'.`,
          );
        }
        if (item.discount !== undefined && item.discount < 0) {
          throw new BadRequestException(
            `Discount cannot be negative for procedure '${item.procedureName}'.`,
          );
        }

        const qty = item.quantity && item.quantity > 0 ? item.quantity : 1;
        const unitFee = new Prisma.Decimal(item.unitFee || 0);
        const itemDiscount = new Prisma.Decimal(item.discount || 0);

        // netFee = (unitFee * qty) - itemDiscount
        const gross = unitFee.mul(qty);
        const net = gross.sub(itemDiscount);
        const netFee = net.greaterThan(0) ? net : new Prisma.Decimal(0);

        stageCost = stageCost.add(netFee);
        planTotalDiscount = planTotalDiscount.add(itemDiscount);

        return {
          procedureCode: item.procedureCode,
          procedureName: item.procedureName,
          category: item.category,
          toothNumber: item.toothNumber,
          surface: item.surface,
          notes: item.notes,
          quantity: qty,
          unitFee,
          discount: itemDiscount,
          netFee,
        };
      });

      planSubtotal = planSubtotal.add(stageCost);

      return {
        stageNumber: stage.stageNumber,
        name: stage.name,
        targetDate: stage.targetDate,
        estimatedCost: stageCost,
        items,
      };
    });

    const taxRate = new Prisma.Decimal(taxRatePercentage || 0);
    const tax = planSubtotal.mul(taxRate).div(100).toDecimalPlaces(2);
    const totalEstimatedCost = planSubtotal.add(tax).toDecimalPlaces(2);

    return {
      calculatedStages,
      subtotal: planSubtotal.toDecimalPlaces(2),
      discount: planTotalDiscount.toDecimalPlaces(2),
      tax,
      totalEstimatedCost,
    };
  }

  /**
   * Resolve patient by id or patientCode within the clinic.
   */
  private async resolvePatient(clinicId: string, patientIdentifier: string) {
    const patient = await this.prisma.patient.findFirst({
      where: {
        clinicId,
        OR: [{ id: patientIdentifier }, { patientCode: patientIdentifier }],
      },
    });

    if (!patient) {
      throw new NotFoundException(
        `Patient with identifier '${patientIdentifier}' not found in this clinic.`,
      );
    }
    return patient;
  }

  /**
   * Create a new treatment plan with multi-stage organization and integrated cost estimates.
   */
  async createTreatmentPlan(
    clinicId: string,
    currentUser: AuthenticatedUser,
    dto: CreateTreatmentPlanDto,
  ) {
    this.assertAuthorizedPractitioner(currentUser);

    if (!dto.title || !dto.title.trim()) {
      throw new BadRequestException('Treatment plan title is required.');
    }

    const patient = await this.resolvePatient(clinicId, dto.patientId);

    // Validate optional appointment
    if (dto.appointmentId) {
      const appt = await this.prisma.appointment.findFirst({
        where: { id: dto.appointmentId, clinicId, patientId: patient.id },
      });
      if (!appt) {
        throw new BadRequestException(
          'Linked appointment not found for this patient in this clinic.',
        );
      }
    }

    // Determine treating doctor
    let doctorId = currentUser.id;
    let doctorName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'Dr. Attending Dentist';

    if (dto.doctorId && dto.doctorId !== currentUser.id) {
      const assignedDoc = await this.prisma.user.findFirst({
        where: { id: dto.doctorId, clinicId, ...practitionerWhere },
      });
      if (!assignedDoc) throw new BadRequestException('Assigned doctor must be an active practitioner in this clinic.');
      if (assignedDoc) {
        doctorId = assignedDoc.id;
        doctorName = assignedDoc.fullName || (assignedDoc as any).name || doctorName;
      }
    }

    this.validateStagesAndProcedures(dto.stages);

    const totals = this.calculateStageAndPlanTotals(dto.stages, dto.taxRate);

    return this.prisma.$transaction(async (tx) => {
      const planNumber = await this.allocatePlanNumber(tx, clinicId);

      // Create main TreatmentPlan record
      const plan = await tx.treatmentPlan.create({
        data: {
          clinicId,
          planNumber,
          patientId: patient.id,
          doctorId,
          doctorName,
          appointmentId: dto.appointmentId || null,
          clinicalNoteId: dto.clinicalNoteId || null,
          title: dto.title.trim(),
          status: TreatmentPlanStatus.PROPOSED,
          notes: dto.notes?.trim() || null,
          subtotal: totals.subtotal,
          discount: totals.discount,
          tax: totals.tax,
          totalEstimatedCost: totals.totalEstimatedCost,
          currentVersion: 1,
          origin: 'CLINICAL',
        },
      });

      // Create Stages and Items
      for (const stage of totals.calculatedStages) {
        const createdStage = await tx.treatmentPlanStage.create({
          data: {
            treatmentPlanId: plan.id,
            stageNumber: stage.stageNumber,
            name: stage.name.trim(),
            status: TreatmentStageStatus.PLANNED,
            targetDate: stage.targetDate ? new Date(stage.targetDate) : null,
            estimatedCost: stage.estimatedCost,
          },
        });

        for (const item of stage.items) {
          await tx.treatmentPlanItem.create({
            data: {
              stageId: createdStage.id,
              procedureCode: item.procedureCode?.trim() || null,
              procedureName: item.procedureName.trim(),
              category: item.category.trim(),
              toothNumber: item.toothNumber?.trim() || null,
              surface: item.surface?.trim() || null,
              quantity: item.quantity || 1,
              unitFee: item.unitFee,
              discount: item.discount,
              netFee: item.netFee,
              status: TreatmentPlanItemStatus.PENDING,
              notes: item.notes?.trim() || null,
            },
          });
        }
      }

      // Snapshot version 1 in TreatmentEstimateRevision
      const itemsSnapshot = totals.calculatedStages.map((s) => ({
        stageNumber: s.stageNumber,
        name: s.name,
        estimatedCost: s.estimatedCost.toString(),
        items: s.items.map((i) => ({
          procedureCode: i.procedureCode,
          procedureName: i.procedureName,
          category: i.category,
          toothNumber: i.toothNumber,
          surface: i.surface,
          quantity: i.quantity,
          unitFee: i.unitFee.toString(),
          discount: i.discount.toString(),
          netFee: i.netFee.toString(),
        })),
      }));

      await tx.treatmentEstimateRevision.create({
        data: {
          treatmentPlanId: plan.id,
          versionNumber: 1,
          revisionReason: 'Initial treatment plan and cost estimate proposal',
          subtotal: totals.subtotal,
          discount: totals.discount,
          tax: totals.tax,
          totalEstimatedCost: totals.totalEstimatedCost,
          itemsSnapshot,
          status: 'PROPOSED',
          createdById: currentUser.id,
          createdByName: doctorName,
        },
      });

      // Audit History
      await tx.treatmentPlanHistory.create({
        data: {
          treatmentPlanId: plan.id,
          clinicId,
          userId: currentUser.id,
          userName: doctorName,
          userRole: currentUser.role,
          action: 'CREATED',
          details: {
            planNumber,
            title: plan.title,
            totalEstimatedCost: totals.totalEstimatedCost.toString(),
            stagesCount: totals.calculatedStages.length,
          },
        },
      });

      const createdPlan = await this.fetchPlanWithRelations(tx, clinicId, plan.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_CREATED',
        `Created treatment plan ${planNumber} (${dto.stages.length} stage(s))`,
        'SUCCESS',
        { treatmentPlanId: plan.id, planNumber, patientId: patient.id },
      );
      return createdPlan;
    }, TX_OPTIONS);
  }

  /**
   * Update or revise an existing treatment plan.
   * If stages/items change, creates a new versioned estimate revision.
   */
  async updateTreatmentPlan(
    clinicId: string,
    currentUser: AuthenticatedUser,
    id: string,
    dto: UpdateTreatmentPlanDto,
  ) {
    this.assertAuthorizedPractitioner(currentUser);

    const existing = await this.prisma.treatmentPlan.findFirst({
      where: { id, clinicId },
      include: { stages: { include: { items: true } } },
    });

    if (!existing) {
      throw new NotFoundException(`Treatment plan #${id} not found in this clinic.`);
    }

    if (existing.status === TreatmentPlanStatus.COMPLETED || existing.status === TreatmentPlanStatus.CANCELLED) {
      throw new BadRequestException(
        `Cannot edit treatment plan #${existing.planNumber} because it is already marked as ${existing.status}.`,
      );
    }

    if (dto.title !== undefined && !dto.title.trim()) {
      throw new BadRequestException('Treatment plan title cannot be blank.');
    }

    if (dto.stages !== undefined) {
      this.validateStagesAndProcedures(dto.stages);
    }

    const willReviseStages = Boolean(dto.stages && dto.stages.length > 0);
    if (willReviseStages && existing.status === TreatmentPlanStatus.ACCEPTED) {
      throw new BadRequestException(
        'Cannot replace treatment stages after the patient has accepted the treatment plan.',
      );
    }

    const allowedStatusOnEdit =
      !dto.status ||
      dto.status === existing.status ||
      (existing.status === TreatmentPlanStatus.REJECTED &&
        dto.status === TreatmentPlanStatus.PROPOSED);
    if (!allowedStatusOnEdit) {
      throw new BadRequestException(
        'Lifecycle status changes must use the acceptance, rejection, or status transition workflow endpoint.',
      );
    }

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'TreatmentPlan', clinicId, existing.id);
      const locked = await tx.treatmentPlan.findFirst({
        where: { id: existing.id, clinicId },
        include: { stages: { include: { items: true } } },
      });
      const current = locked || existing;

      if (current.status === TreatmentPlanStatus.COMPLETED || current.status === TreatmentPlanStatus.CANCELLED) {
        throw new BadRequestException(
          `Cannot edit treatment plan #${current.planNumber} because it is already marked as ${current.status}.`,
        );
      }

      if (willReviseStages) {
        if (current.status === TreatmentPlanStatus.ACCEPTED) {
          throw new BadRequestException(
            'Cannot replace treatment stages after the patient has accepted the treatment plan.',
          );
        }
        const hasCompletedItem = (current.stages || []).some((st: any) =>
          (st.items || []).some((it: any) => it.status === TreatmentPlanItemStatus.COMPLETED),
        );
        if (current.status === TreatmentPlanStatus.IN_PROGRESS && hasCompletedItem) {
          throw new BadRequestException(
            'Cannot replace treatment stages after procedures in this active plan have already been completed.',
          );
        }
      }
      let subtotal = existing.subtotal;
      let discount = existing.discount;
      let tax = existing.tax;
      let totalEstimatedCost = existing.totalEstimatedCost;
      let newVersion = existing.currentVersion;
      let doctorId = existing.doctorId;
      let doctorName = existing.doctorName;

      if (dto.doctorId && dto.doctorId !== existing.doctorId) {
        const assignedDoctor = await tx.user.findFirst({
          where: { id: dto.doctorId, clinicId, ...practitionerWhere },
        });
        if (!assignedDoctor) throw new BadRequestException('Assigned doctor must be an active practitioner in this clinic.');
        if (assignedDoctor) {
          doctorId = assignedDoctor.id;
          doctorName = assignedDoctor.fullName || (assignedDoctor as any).name || doctorName;
        }
      }

      // If stages are provided, calculate new totals and create a new estimate revision
      if (dto.stages && dto.stages.length > 0) {
        const totals = this.calculateStageAndPlanTotals(dto.stages, dto.taxRate);
        subtotal = totals.subtotal;
        discount = totals.discount;
        tax = totals.tax;
        totalEstimatedCost = totals.totalEstimatedCost;
        newVersion = existing.currentVersion + 1;

        // Delete previous stages and recreate (Cascade deletes items)
        await tx.treatmentPlanStage.deleteMany({
          where: { treatmentPlanId: existing.id },
        });

        for (const stage of totals.calculatedStages) {
          const createdStage = await tx.treatmentPlanStage.create({
            data: {
              treatmentPlanId: existing.id,
              stageNumber: stage.stageNumber,
              name: stage.name.trim(),
              status: TreatmentStageStatus.PLANNED,
              targetDate: stage.targetDate ? new Date(stage.targetDate) : null,
              estimatedCost: stage.estimatedCost,
            },
          });

          for (const item of stage.items) {
            await tx.treatmentPlanItem.create({
              data: {
                stageId: createdStage.id,
                procedureCode: item.procedureCode?.trim() || null,
                procedureName: item.procedureName.trim(),
                category: item.category.trim(),
                toothNumber: item.toothNumber?.trim() || null,
                surface: item.surface?.trim() || null,
                quantity: item.quantity || 1,
                unitFee: item.unitFee,
                discount: item.discount,
                netFee: item.netFee,
                status: TreatmentPlanItemStatus.PENDING,
                notes: item.notes?.trim() || null,
              },
            });
          }
        }

        const itemsSnapshot = totals.calculatedStages.map((s) => ({
          stageNumber: s.stageNumber,
          name: s.name,
          estimatedCost: s.estimatedCost.toString(),
          items: s.items.map((i) => ({
            procedureCode: i.procedureCode,
            procedureName: i.procedureName,
            category: i.category,
            toothNumber: i.toothNumber,
            surface: i.surface,
            quantity: i.quantity,
            unitFee: i.unitFee.toString(),
            discount: i.discount.toString(),
            netFee: i.netFee.toString(),
          })),
        }));

        const userName =
          currentUser.fullName ||
          (currentUser as any).name ||
          'Attending Doctor';

        await tx.treatmentEstimateRevision.create({
          data: {
            treatmentPlanId: existing.id,
            versionNumber: newVersion,
            revisionReason:
              dto.revisionReason?.trim() ||
              `Estimate revision v${newVersion} - clinical adjustments`,
            subtotal,
            discount,
            tax,
            totalEstimatedCost,
            itemsSnapshot,
            status: 'PROPOSED',
            createdById: currentUser.id,
            createdByName: userName,
          },
        });

        await tx.treatmentPlanHistory.create({
          data: {
            treatmentPlanId: existing.id,
            clinicId,
            userId: currentUser.id,
            userName,
            userRole: currentUser.role,
            action: 'ESTIMATE_REVISED',
            details: {
              newVersion,
              revisionReason: dto.revisionReason,
              totalEstimatedCost: totalEstimatedCost.toString(),
            },
          },
        });
      }

      const nextStatus = dto.status || current.status;

      await tx.treatmentPlan.update({
        where: { id: existing.id },
        data: {
          title: dto.title ? dto.title.trim() : existing.title,
          notes: dto.notes !== undefined ? dto.notes?.trim() || null : existing.notes,
          status: nextStatus,
          subtotal,
          discount,
          tax,
          totalEstimatedCost,
          currentVersion: newVersion,
          doctorId,
          doctorName,
        },
      });

      const updatedPlan = await this.fetchPlanWithRelations(tx, clinicId, existing.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_UPDATED',
        `Updated treatment plan ${existing.planNumber} (v${newVersion})`,
        'SUCCESS',
        { treatmentPlanId: existing.id, planNumber: existing.planNumber, version: newVersion },
      );
      return updatedPlan;
    }, TX_OPTIONS);
  }

  /**
   * Record patient acceptance of a specific estimate revision version.
   * Explicitly notes whether it was staff-recorded vs written/digital consent.
   */
  async recordAcceptance(
    clinicId: string,
    currentUser: AuthenticatedUser,
    id: string,
    dto: RecordAcceptanceDto,
  ) {

    this.assertAuthorizedPractitioner(currentUser);   const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id, clinicId },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment plan #${id} not found in this clinic.`);
    }

    if (!['PROPOSED', 'PENDING', 'REJECTED'].includes(plan.status) || dto.versionNumber !== plan.currentVersion) {
      throw new BadRequestException('Only the current proposed estimate may be accepted.');
    }
    if (dto.isStaffRecorded === false || dto.acceptanceMethod === AcceptanceMethod.DIGITAL_SIGNATURE || dto.acceptanceMethod === AcceptanceMethod.PATIENT_PORTAL) {
      throw new BadRequestException('This staff endpoint cannot attest direct patient signing. Record staff acceptance or verified written consent.');
    }
    if (dto.acceptanceMethod === AcceptanceMethod.WRITTEN_CONSENT && (!dto.evidenceDocumentId || !await this.prisma.patientDocument.findFirst({
      where: { id: dto.evidenceDocumentId, clinicId, patientId: plan.patientId, category: 'Consent' }, select: { id: true },
    }))) throw new BadRequestException('Written consent requires an existing consent document for this patient.');
    const revision = await this.prisma.treatmentEstimateRevision.findUnique({
      where: {
        treatmentPlanId_versionNumber: {
          treatmentPlanId: plan.id,
          versionNumber: dto.versionNumber,
        },
      },
    });

    if (!revision) {
      throw new BadRequestException(
        `Estimate version #${dto.versionNumber} does not exist for plan #${plan.planNumber}.`,
      );
    }

    const userName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'Authorized Staff';

    const isStaffRecorded = true;

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'TreatmentPlan', clinicId, plan.id);
      const current = await tx.treatmentPlan.findFirst({ where: { id: plan.id, clinicId } });
      if (!current || current.status !== plan.status || current.currentVersion !== plan.currentVersion) throw new BadRequestException('Treatment plan changed; reload before retrying.');

      // Mark the estimate revision as accepted
      await tx.treatmentEstimateRevision.update({
        where: { id: revision.id },
        data: {
          status: 'ACCEPTED',
          acceptedAt: new Date(),
          acceptedByName: dto.patientAcceptedByName.trim(),
          acceptanceMethod: dto.acceptanceMethod,
          isStaffRecorded,
        },
      });

      // Update plan status
      const updatedPlan = await tx.treatmentPlan.update({
        where: { id: plan.id, clinicId, status: plan.status, currentVersion: plan.currentVersion },
        data: {
          status: TreatmentPlanStatus.ACCEPTED,
          acceptedVersion: dto.versionNumber,
          patientAcceptedAt: new Date(),
          patientAcceptedByName: dto.patientAcceptedByName.trim(),
          acceptanceMethod: dto.acceptanceMethod,
          isStaffRecorded,
          acceptanceRecordedById: currentUser.id,
          acceptanceRecordedByName: userName,
          rejectionReason: null,
          rejectedAt: null,
          rejectedById: null,
        },
      });

      // Log auditable event
      await tx.treatmentPlanHistory.create({
        data: {
          treatmentPlanId: plan.id,
          clinicId,
          userId: currentUser.id,
          userName,
          userRole: currentUser.role,
          action: 'ACCEPTED',
          details: {
            evidenceDocumentId: dto.evidenceDocumentId,
            versionNumber: dto.versionNumber,
            patientAcceptedByName: dto.patientAcceptedByName.trim(),
            acceptanceMethod: dto.acceptanceMethod,
            isStaffRecorded,
            notes: dto.notes,
            disclaimer: isStaffRecorded
              ? 'Recorded by clinic staff on behalf of patient/guardian; not a direct patient digital signature.'
              : 'Direct patient signed consent.',
          },
        },
      });

      const hydratedPlan = await this.fetchPlanWithRelations(tx, clinicId, updatedPlan.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_ACCEPTED',
        `Accepted treatment plan ${plan.planNumber} (v${dto.versionNumber})`,
        'SUCCESS',
        { treatmentPlanId: plan.id, planNumber: plan.planNumber, version: dto.versionNumber },
      );
      return hydratedPlan;
    }, TX_OPTIONS);
  }

  /**
   * Record patient rejection / declined treatment plan.
   */
  async recordRejection(
    clinicId: string,
    currentUser: AuthenticatedUser,
    id: string,
    dto: RecordRejectionDto,
  ) {

    this.assertAuthorizedPractitioner(currentUser);   const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id, clinicId },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment plan #${id} not found in this clinic.`);
    }

    if (!['PROPOSED', 'PENDING'].includes(plan.status)) throw new BadRequestException('Only a proposed plan may be rejected.');
    const userName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'Authorized Staff';

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'TreatmentPlan', clinicId, plan.id);
      const current = await tx.treatmentPlan.findFirst({ where: { id: plan.id, clinicId } });
      if (!current || current.status !== plan.status || current.currentVersion !== plan.currentVersion) throw new BadRequestException('Treatment plan changed; reload before retrying.');

      const updatedPlan = await tx.treatmentPlan.update({
        where: { id: plan.id, clinicId, status: plan.status, currentVersion: plan.currentVersion },
        data: {
          status: TreatmentPlanStatus.REJECTED,
          rejectionReason: dto.rejectionReason.trim(),
          rejectedAt: new Date(),
          rejectedById: currentUser.id,
        },
      });

      await tx.treatmentPlanHistory.create({
        data: {
          treatmentPlanId: plan.id,
          clinicId,
          userId: currentUser.id,
          userName,
          userRole: currentUser.role,
          action: 'REJECTED',
          details: {
            reason: dto.rejectionReason.trim(),
            notes: dto.notes,
          },
        },
      });

      const hydratedPlan = await this.fetchPlanWithRelations(tx, clinicId, updatedPlan.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_REJECTED',
        `Rejected treatment plan ${plan.planNumber}`,
        'SUCCESS',
        { treatmentPlanId: plan.id, planNumber: plan.planNumber },
      );
      return hydratedPlan;
    }, TX_OPTIONS);
  }

  /**
   * Update plan lifecycle status (e.g. IN_PROGRESS, COMPLETED, CANCELLED).
   */
  async updatePlanStatus(
    clinicId: string,
    currentUser: AuthenticatedUser,
    id: string,
    dto: UpdatePlanStatusDto,
  ) {

    this.assertAuthorizedPractitioner(currentUser);   const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id, clinicId },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment plan #${id} not found in this clinic.`);
    }

    const transitions: Record<string, string[]> = {
      PROPOSED: ['PENDING', 'CANCELLED'], PENDING: ['CANCELLED'],
      ACCEPTED: ['IN_PROGRESS', 'CANCELLED'], IN_PROGRESS: ['COMPLETED', 'PENDING', 'CANCELLED'],
      REJECTED: ['PROPOSED', 'CANCELLED'], COMPLETED: [], CANCELLED: [],
    };
    if (!(transitions[plan.status] || []).includes(dto.status)) {
      throw new BadRequestException('Invalid treatment plan status transition. Use the acceptance/rejection endpoint for patient decisions.');
    }
    const userName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'Authorized Staff';

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'TreatmentPlan', clinicId, plan.id);
      const current = await tx.treatmentPlan.findFirst({ where: { id: plan.id, clinicId } });
      if (!current || current.status !== plan.status || current.currentVersion !== plan.currentVersion) throw new BadRequestException('Treatment plan changed; reload before retrying.');

      if (
        dto.status === TreatmentPlanStatus.IN_PROGRESS ||
        dto.status === TreatmentPlanStatus.COMPLETED
      ) {
        const stages =
          (await tx.treatmentPlanStage?.findMany?.({
            where: { treatmentPlanId: plan.id },
            include: { items: true },
          })) ?? [];
        const allItems = stages.flatMap((s: any) => s.items || []);
        await this.assertSurgicalPlanConsent(
          tx,
          clinicId,
          currentUser,
          plan,
          allItems,
          dto.status === TreatmentPlanStatus.COMPLETED ? 'COMPLETED' : 'IN_PROGRESS',
        );

        if (dto.status === TreatmentPlanStatus.COMPLETED) {
          const activeItems = allItems.filter(
            (i: any) => i.status !== TreatmentPlanItemStatus.CANCELLED,
          );
          if (stages.length === 0 || activeItems.length === 0) {
            throw new BadRequestException(
              'Cannot complete treatment plan until all required procedures and stages are completed.',
            );
          }
          const hasIncompleteItems = activeItems.some(
            (i: any) => i.status !== TreatmentPlanItemStatus.COMPLETED,
          );
          if (hasIncompleteItems) {
            throw new BadRequestException(
              'Cannot complete treatment plan until all required procedures and stages are completed.',
            );
          }
          for (const st of stages) {
            if (st.status !== TreatmentStageStatus.COMPLETED) {
              await tx.treatmentPlanStage.update({
                where: { id: st.id },
                data: { status: TreatmentStageStatus.COMPLETED },
              });
            }
          }
        }
      }

      const updatedPlan = await tx.treatmentPlan.update({
        where: { id: plan.id, clinicId, status: plan.status, currentVersion: plan.currentVersion },
        data: {
          status: dto.status,
        },
      });

      await tx.treatmentPlanHistory.create({
        data: {
          treatmentPlanId: plan.id,
          clinicId,
          userId: currentUser.id,
          userName,
          userRole: currentUser.role,
          action: 'STATUS_CHANGED',
          details: {
            previousStatus: plan.status,
            newStatus: dto.status,
            reason: dto.reason,
          },
        },
      });

      const hydratedPlan = await this.fetchPlanWithRelations(tx, clinicId, updatedPlan.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_STATUS_CHANGED',
        `Treatment plan ${plan.planNumber} transitioned ${plan.status} -> ${dto.status}`,
        'SUCCESS',
        { treatmentPlanId: plan.id, planNumber: plan.planNumber, from: plan.status, to: dto.status },
      );
      return hydratedPlan;
    }, TX_OPTIONS);
  }

  /**
   * Update procedure item status (e.g. PENDING -> IN_PROGRESS -> COMPLETED, or DEFERRED / CANCELLED).
   */
  async updatePlanItemStatus(
    clinicId: string,
    currentUser: AuthenticatedUser,
    planId: string,
    itemId: string,
    dto: UpdatePlanItemDto,
  ) {

    this.assertAuthorizedPractitioner(currentUser);   const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id: planId, clinicId },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment plan #${planId} not found.`);
    }

    const item = await this.prisma.treatmentPlanItem.findUnique({
      where: { id: itemId },
      include: { stage: true },
    });

    if (!item || item.stage.treatmentPlanId !== plan.id) {
      throw new NotFoundException(`Procedure item #${itemId} not found in this plan.`);
    }

    if (!['ACCEPTED', 'IN_PROGRESS'].includes(plan.status) || ['COMPLETED', 'CANCELLED'].includes(item.status)) {
      throw new BadRequestException('Procedures may only progress on an accepted active plan; terminal items cannot be changed.');
    }
    const itemTransitions: Record<string, string[]> = { PENDING: ['IN_PROGRESS', 'COMPLETED', 'DEFERRED', 'CANCELLED'], IN_PROGRESS: ['COMPLETED', 'DEFERRED', 'CANCELLED'], DEFERRED: ['PENDING', 'IN_PROGRESS', 'CANCELLED'] };
    if (!(itemTransitions[item.status] || []).includes(dto.status)) throw new BadRequestException('Invalid procedure status transition.');
    const userName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'Authorized Staff';

    return this.prisma.$transaction(async (tx) => {
      await lockTenantRecord(tx, 'TreatmentPlan', clinicId, plan.id);
      const current = await tx.treatmentPlan.findFirst({ where: { id: plan.id, clinicId } });
      if (!current || current.status !== plan.status || current.currentVersion !== plan.currentVersion) throw new BadRequestException('Treatment plan changed; reload before retrying.');

      const allPlanItems = await tx.treatmentPlanItem.findMany({
        where: { stage: { treatmentPlanId: plan.id } },
      });
      const effectivePlanItems = allPlanItems.map((i) => ({
        ...i,
        status: i.id === item.id ? dto.status : i.status,
      }));
      const activePlanItems = effectivePlanItems.filter(
        (i) => i.status !== TreatmentPlanItemStatus.CANCELLED,
      );
      const willCompletePlan =
        activePlanItems.length > 0 &&
        activePlanItems.every((i) => i.status === TreatmentPlanItemStatus.COMPLETED);
      const willStartPlan =
        plan.status === TreatmentPlanStatus.ACCEPTED &&
        (dto.status === TreatmentPlanItemStatus.IN_PROGRESS ||
          dto.status === TreatmentPlanItemStatus.COMPLETED);

      if (dto.status === TreatmentPlanItemStatus.IN_PROGRESS || dto.status === TreatmentPlanItemStatus.COMPLETED) {
        const consentPhase =
          willCompletePlan || dto.status === TreatmentPlanItemStatus.COMPLETED
            ? 'COMPLETED'
            : 'IN_PROGRESS';
        if (willStartPlan || willCompletePlan) {
          await this.assertSurgicalPlanConsent(
            tx,
            clinicId,
            currentUser,
            plan,
            effectivePlanItems,
            consentPhase,
          );
        } else {
          await this.assertSurgicalPlanConsent(
            tx,
            clinicId,
            currentUser,
            plan,
            [{ ...item, status: dto.status }],
            consentPhase,
          );
        }
      }

      await tx.treatmentPlanItem.update({
        where: { id: item.id, status: item.status, stage: { treatmentPlan: { clinicId, status: plan.status } } },
        data: {
          status: dto.status,
          notes: dto.notes !== undefined ? dto.notes?.trim() || null : item.notes,
        },
      });

      // Check stage progression excluding cancelled items
      const allStageItems = await tx.treatmentPlanItem.findMany({
        where: { stageId: item.stageId },
      });

      const effectiveStageItems = allStageItems.map((i) => ({
        ...i,
        status: i.id === item.id ? dto.status : i.status,
      }));

      const activeStageItems = effectiveStageItems.filter(
        (i) => i.status !== TreatmentPlanItemStatus.CANCELLED,
      );

      const allStageCompleted =
        activeStageItems.length > 0 &&
        activeStageItems.every(
          (i) => i.status === TreatmentPlanItemStatus.COMPLETED,
        );

      if (allStageCompleted) {
        await tx.treatmentPlanStage.update({
          where: { id: item.stageId },
          data: { status: TreatmentStageStatus.COMPLETED },
        });
      } else {
        const anyInProgress = effectiveStageItems.some(
          (i) =>
            i.status === TreatmentPlanItemStatus.IN_PROGRESS ||
            i.status === TreatmentPlanItemStatus.COMPLETED,
        );
        if (anyInProgress) {
          await tx.treatmentPlanStage.update({
            where: { id: item.stageId },
            data: { status: TreatmentStageStatus.IN_PROGRESS },
          });
        }
      }

      // Automatically transition plan lifecycle:
      // If plan is ACCEPTED and procedure begins/completes -> IN_PROGRESS
      if (willStartPlan) {
        await tx.treatmentPlan.update({
          where: { id: plan.id },
          data: { status: TreatmentPlanStatus.IN_PROGRESS },
        });
      }

      // Check if ALL non-cancelled items across all stages in the plan are completed
      if (willCompletePlan) {
        await tx.treatmentPlan.update({
          where: { id: plan.id },
          data: { status: TreatmentPlanStatus.COMPLETED },
        });
      }

      await tx.treatmentPlanHistory.create({
        data: {
          treatmentPlanId: plan.id,
          clinicId,
          userId: currentUser.id,
          userName,
          userRole: currentUser.role,
          action: 'ITEM_UPDATED',
          details: {
            procedureName: item.procedureName,
            toothNumber: item.toothNumber,
            previousStatus: item.status,
            newStatus: dto.status,
            notes: dto.notes,
          },
        },
      });

      const hydratedPlan = await this.fetchPlanWithRelations(tx, clinicId, plan.id);
      this.recordPlanAudit(
        clinicId,
        currentUser,
        'TREATMENT_PLAN_ITEM_UPDATED',
        `Updated procedure '${item.procedureName}' (${item.status} -> ${dto.status}) on ${plan.planNumber}`,
        'SUCCESS',
        { treatmentPlanId: plan.id, planNumber: plan.planNumber, itemId: item.id, to: dto.status },
      );
      return hydratedPlan;
    }, TX_OPTIONS);
  }

  /**
   * Get treatment plans with filtering, search, and pagination.
   */
  async getTreatmentPlans(clinicId: string, query: TreatmentPlanQueryDto) {
    const where: Prisma.TreatmentPlanWhereInput = { clinicId };

    if (query.patientId) {
      where.patientId = query.patientId;
    }

    if (query.doctorId) {
      where.doctorId = query.doctorId;
    }

    if (query.status) {
      where.status = query.status;
    }

    if (query.search && query.search.trim()) {
      const s = query.search.trim();
      where.OR = [
        { planNumber: { contains: s, mode: 'insensitive' } },
        { title: { contains: s, mode: 'insensitive' } },
        { doctorName: { contains: s, mode: 'insensitive' } },
        { patient: { firstName: { contains: s, mode: 'insensitive' } } },
        { patient: { lastName: { contains: s, mode: 'insensitive' } } },
        { patient: { patientCode: { contains: s, mode: 'insensitive' } } },
      ];
    }

    const [total, items] = await Promise.all([
      this.prisma.treatmentPlan.count({ where }),
      this.prisma.treatmentPlan.findMany({
        where,
        include: {
          patient: {
            select: {
              id: true,
              patientCode: true,
              firstName: true,
              lastName: true,
              gender: true,
              dateOfBirth: true,
              mobile: true,
            },
          },
          stages: {
            orderBy: { stageNumber: 'asc' },
            include: { items: { orderBy: { createdAt: 'asc' } } },
          },
          estimateRevisions: {
            orderBy: { versionNumber: 'desc' },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: query.limit || 50,
        skip: query.offset || 0,
      }),
    ]);

    return {
      total,
      limit: query.limit || 50,
      offset: query.offset || 0,
      items,
    };
  }

  /**
   * Get single treatment plan by ID with stages, items, revision history, and audit log.
   */
  async getTreatmentPlanById(clinicId: string, id: string) {
    const plan = await this.prisma.treatmentPlan.findFirst({
      where: { id, clinicId },
      include: {
        patient: true,
        stages: {
          orderBy: { stageNumber: 'asc' },
          include: { items: { orderBy: { createdAt: 'asc' } } },
        },
        estimateRevisions: {
          orderBy: { versionNumber: 'desc' },
        },
        histories: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });

    if (!plan) {
      throw new NotFoundException(`Treatment plan #${id} not found in this clinic.`);
    }

    return plan;
  }

  /**
   * Get all treatment plans for a specific patient.
   */
  async getPatientTreatmentPlans(clinicId: string, patientId: string) {
    const patient = await this.resolvePatient(clinicId, patientId);

    return this.prisma.treatmentPlan.findMany({
      where: { clinicId, patientId: patient.id },
      include: {
        stages: {
          orderBy: { stageNumber: 'asc' },
          include: { items: true },
        },
        estimateRevisions: {
          orderBy: { versionNumber: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });
  }

  /**
   * Safe, explicit legacy data migration / import strategy.
   * Maps legacy localStorage records into structured treatment plans.
   * Does not overwrite existing plans or import duplicates.
   */
  async importLegacyPlans(
    clinicId: string,
    currentUser: AuthenticatedUser,
    dto: ImportLegacyPlansDto,
  ) {
    this.assertAuthorizedPractitioner(currentUser);

    const userName =
      currentUser.fullName ||
      (currentUser as any).name ||
      'System Migration';

    const results = {
      imported: 0,
      skipped: 0,
      errors: [] as string[],
    };

    for (const legacy of dto.plans) {
      try {
        const patient = await this.prisma.patient.findFirst({
          where: {
            clinicId,
            OR: [
              { id: legacy.patientId },
              { patientCode: legacy.patientId },
            ],
          },
        });

        if (!patient) {
          results.skipped++;
          results.errors.push(
            `Skipped legacy plan for patient '${legacy.patientId}': Patient not found.`,
          );
          continue;
        }

        // Map legacy status safely
        let mappedStatus: TreatmentPlanStatus = TreatmentPlanStatus.PROPOSED;
        const rawStatus = (legacy.status || '').toLowerCase().trim();
        if (rawStatus === 'accepted') mappedStatus = TreatmentPlanStatus.ACCEPTED;
        else if (rawStatus === 'in progress' || rawStatus === 'in-progress') mappedStatus = TreatmentPlanStatus.IN_PROGRESS;
        else if (rawStatus === 'completed') mappedStatus = TreatmentPlanStatus.COMPLETED;
        else if (rawStatus === 'pending') mappedStatus = TreatmentPlanStatus.PENDING;
        else if (rawStatus === 'declined' || rawStatus === 'rejected') mappedStatus = TreatmentPlanStatus.REJECTED;

        // Idempotency check: Skip if legacyId was already imported for this clinic
        if (legacy.legacyId) {
          const alreadyImported = await this.prisma.treatmentPlan.findFirst({
            where: {
              clinicId,
              origin: 'IMPORTED_LEGACY',
              notes: { contains: legacy.legacyId },
            },
          });
          if (alreadyImported) {
            results.skipped++;
            continue;
          }
        }

        const cost = new Prisma.Decimal(legacy.cost || 0);

        await this.prisma.$transaction(async (tx) => {
          const planNumber = await this.allocatePlanNumber(tx, clinicId);

          const plan = await tx.treatmentPlan.create({
            data: {
              clinicId,
              planNumber,
              patientId: patient.id,
              doctorId: currentUser.id,
              doctorName: legacy.doctor || userName,
              title: `${legacy.procedure} (Imported)`,
              status: mappedStatus,
              notes: legacy.notes ? `Legacy Plan #${legacy.legacyId || 'N/A'}: ${legacy.notes}` : `Imported from legacy records (#${legacy.legacyId || 'N/A'})`,
              subtotal: cost,
              discount: new Prisma.Decimal(0),
              tax: new Prisma.Decimal(0),
              totalEstimatedCost: cost,
              currentVersion: 1,
              origin: 'IMPORTED_LEGACY',
              createdAt: legacy.date ? new Date(legacy.date) : new Date(),
            },
          });

          const stage = await tx.treatmentPlanStage.create({
            data: {
              treatmentPlanId: plan.id,
              stageNumber: 1,
              name: 'Stage 1: Primary Treatment',
              status: mappedStatus === TreatmentPlanStatus.COMPLETED ? TreatmentStageStatus.COMPLETED : TreatmentStageStatus.PLANNED,
              estimatedCost: cost,
            },
          });

          await tx.treatmentPlanItem.create({
            data: {
              stageId: stage.id,
              procedureName: legacy.procedure,
              category: legacy.category || 'General Dentistry',
              toothNumber: legacy.toothNumber || null,
              unitFee: cost,
              discount: new Prisma.Decimal(0),
              netFee: cost,
              status: mappedStatus === TreatmentPlanStatus.COMPLETED ? TreatmentPlanItemStatus.COMPLETED : TreatmentPlanItemStatus.PENDING,
            },
          });

          await tx.treatmentEstimateRevision.create({
            data: {
              treatmentPlanId: plan.id,
              versionNumber: 1,
              revisionReason: 'Legacy record import',
              subtotal: cost,
              discount: new Prisma.Decimal(0),
              tax: new Prisma.Decimal(0),
              totalEstimatedCost: cost,
              itemsSnapshot: [{
                stageNumber: 1,
                name: 'Stage 1: Primary Treatment',
                items: [{
                  procedureName: legacy.procedure,
                  category: legacy.category || 'General Dentistry',
                  toothNumber: legacy.toothNumber,
                  netFee: cost.toString(),
                }],
              }],
              status: mappedStatus === TreatmentPlanStatus.ACCEPTED ? 'ACCEPTED' : 'PROPOSED',
              createdById: currentUser.id,
              createdByName: userName,
            },
          });

          await tx.treatmentPlanHistory.create({
            data: {
              treatmentPlanId: plan.id,
              clinicId,
              userId: currentUser.id,
              userName,
              userRole: currentUser.role,
              action: 'CREATED',
              details: {
                origin: 'IMPORTED_LEGACY',
                legacyId: legacy.legacyId,
              },
            },
          });
        }, TX_OPTIONS);

        results.imported++;
      } catch (err: any) {
        results.errors.push(`Error importing ${legacy.procedure}: ${err.message}`);
      }
    }

    return results;
  }

  /**
   * Helper to retrieve full plan object with relations.
   */
  private async fetchPlanWithRelations(
    tx: Prisma.TransactionClient,
    clinicId: string,
    id: string,
  ) {
    return tx.treatmentPlan.findFirst({
      where: { id, clinicId },
      include: {
        patient: {
          select: {
            id: true,
            patientCode: true,
            firstName: true,
            lastName: true,
            gender: true,
            dateOfBirth: true,
            mobile: true,
          },
        },
        stages: {
          orderBy: { stageNumber: 'asc' },
          include: { items: { orderBy: { createdAt: 'asc' } } },
        },
        estimateRevisions: {
          orderBy: { versionNumber: 'desc' },
        },
        histories: {
          orderBy: { createdAt: 'desc' },
        },
      },
    });
  }
}
