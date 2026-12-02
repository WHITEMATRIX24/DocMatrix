import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import type { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { surgeryConsentPolicy } from '../common/clinical-governance.js';
import {
  ALL_FDI_TEETH,
  DENTAL_CONDITION_CATALOG,
  findConditionDefinition,
  getFdiToothType,
  getValidSurfacesForTooth,
} from './odontogram.catalog.js';
import {
  AddOdontogramConditionDto,
  AddOdontogramTreatmentDto,
  SavePeriodontalEntryDto,
  UpdateOdontogramConditionDto,
  UpdateOdontogramTreatmentDto,
  UpsertOdontogramDto,
} from './dto/odontogram.dto.js';

@Injectable()
export class OdontogramService {
  constructor(private readonly prisma: PrismaService) {}

  private async resolvePatient(clinicId: string, patientIdOrCode: string) {
    if (!patientIdOrCode) {
      throw new BadRequestException('Patient identifier is required.');
    }
    const patient = await this.prisma.patient.findFirst({
      where: {
        clinicId,
        OR: [{ id: patientIdOrCode }, { patientCode: patientIdOrCode }],
      },
    });
    if (!patient) {
      throw new NotFoundException(`Patient not found with identifier "${patientIdOrCode}".`);
    }
    return patient;
  }

  private normalizeSurfaces(toothNumber: number, surfaces?: string[]): string[] {
    if (!surfaces || surfaces.length === 0) return ['WHOLE'];
    const allowed = new Set<string>(getValidSurfacesForTooth(toothNumber));
    const cleaned = Array.from(
      new Set(
        surfaces
          .map((s) => String(s || '').trim().toUpperCase())
          .filter(Boolean),
      ),
    );
    for (const s of cleaned) {
      if (!allowed.has(s)) {
        throw new BadRequestException(
          `Surface "${s}" is not valid for FDI tooth ${toothNumber}. Allowed: ${Array.from(allowed).join(', ')}.`,
        );
      }
    }
    return cleaned.length > 0 ? cleaned : ['WHOLE'];
  }

  private surfacesSignature(surfaces: string[]): string {
    return Array.from(new Set(surfaces.map((s) => String(s || '').trim().toUpperCase()).filter(Boolean)))
      .sort()
      .join('|');
  }

  private parseDateOrThrow(raw: string | undefined, fieldName: string): Date | null {
    if (!raw) return null;
    const parsed = new Date(raw);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${fieldName} must be a valid ISO-8601 date.`);
    }
    return parsed;
  }

  private async validateLinkedEntities(
    tx: any,
    clinicId: string,
    patientId: string,
    links: {
      appointmentId?: string | null;
      treatmentPlanId?: string | null;
      invoiceId?: string | null;
    },
  ): Promise<void> {
    if (links.appointmentId) {
      const appt = await tx.appointment?.findFirst({
        where: { id: links.appointmentId, clinicId, patientId },
        select: { id: true },
      });
      if (!appt) {
        throw new NotFoundException('Specified appointment does not belong to this patient/clinic.');
      }
    }
    if (links.treatmentPlanId) {
      const plan = await tx.treatmentPlan?.findFirst({
        where: { id: links.treatmentPlanId, clinicId, patientId },
        select: { id: true },
      });
      if (!plan) {
        throw new NotFoundException('Specified treatment plan does not belong to this patient/clinic.');
      }
    }
    if (links.invoiceId) {
      const invoice = await tx.invoice?.findFirst({
        where: {
          clinicId,
          patientId,
          status: { not: 'VOID' },
          OR: [{ id: links.invoiceId }, { invoiceNumber: links.invoiceId }],
        },
        select: { id: true },
      });
      if (!invoice) {
        throw new NotFoundException('Specified invoice does not belong to this patient/clinic.');
      }
    }
  }

  private async ensureOdontogram(
    tx: any,
    clinicId: string,
    patientId: string,
    actor?: AuthenticatedUser,
    dentitionType?: string,
  ) {
    const existing = await tx.patientOdontogram.findUnique({
      where: { clinicId_patientId: { clinicId, patientId } },
    });
    if (existing) return existing;

    return tx.patientOdontogram.create({
      data: {
        clinicId,
        patientId,
        dentitionType: dentitionType || 'PERMANENT',
        treatingDoctorId: actor?.id || null,
        treatingDoctorName: actor?.fullName || null,
      },
    });
  }

  private inferConditionFromProcedure(procedureName: string): string | null {
    const p = (procedureName || '').toLowerCase();
    if (/extract|exodontia|wisdom tooth removal/.test(p)) return 'EXTRACTED';
    if (/implant/.test(p)) return 'IMPLANT';
    if (/root canal|rct|pulpectomy|endodontic/.test(p)) return 'RCT';
    if (/crown/.test(p)) return 'CROWN';
    if (/bridge/.test(p)) return 'BRIDGE';
    if (/sealant/.test(p)) return 'SEALANT';
    if (/temp.*fill|temporary/.test(p)) return 'TEMP_FILLING';
    if (/fill|restor|composite|amalgam|gic/.test(p)) return 'FILLING';
    return null;
  }

  private serializeTreatment(t: any) {
    return {
      ...t,
      estimatedCost: Number(t.estimatedCost ?? 0),
      plannedDate: t.plannedDate ? t.plannedDate.toISOString() : null,
      completedDate: t.completedDate ? t.completedDate.toISOString() : null,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    };
  }

  async getOdontogram(clinicId: string, patientIdOrCode: string) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const odontogram = await this.prisma.patientOdontogram.findUnique({
      where: { clinicId_patientId: { clinicId, patientId: patient.id } },
      include: {
        conditions: { orderBy: [{ toothNumber: 'asc' }, { diagnosedAt: 'desc' }] },
        treatments: { orderBy: [{ createdAt: 'desc' }] },
        histories: { orderBy: [{ changedAt: 'desc' }], take: 200 },
        periodontal: { orderBy: [{ recordedAt: 'desc' }] },
      },
    });

    if (!odontogram) {
      return {
        id: null,
        clinicId,
        patientId: patient.patientCode,
        patientUuid: patient.id,
        dentitionType: 'PERMANENT',
        isEmpty: true,
        lastExaminedAt: null,
        treatingDoctorName: null,
        notes: null,
        createdAt: null,
        updatedAt: null,
        conditions: [],
        treatments: [],
        histories: [],
        periodontal: [],
        conditionCatalog: DENTAL_CONDITION_CATALOG,
      };
    }

    return {
      id: odontogram.id,
      clinicId: odontogram.clinicId,
      patientId: patient.patientCode,
      patientUuid: patient.id,
      dentitionType: odontogram.dentitionType,
      isEmpty: odontogram.conditions.length === 0 && odontogram.treatments.length === 0,
      lastExaminedAt: odontogram.lastExaminedAt ? odontogram.lastExaminedAt.toISOString() : null,
      treatingDoctorId: odontogram.treatingDoctorId,
      treatingDoctorName: odontogram.treatingDoctorName,
      notes: odontogram.notes,
      createdAt: odontogram.createdAt.toISOString(),
      updatedAt: odontogram.updatedAt.toISOString(),
      conditions: odontogram.conditions.map((c) => ({
        ...c,
        diagnosedAt: c.diagnosedAt.toISOString(),
        createdAt: c.createdAt.toISOString(),
        updatedAt: c.updatedAt.toISOString(),
      })),
      treatments: odontogram.treatments.map((t) => this.serializeTreatment(t)),
      histories: odontogram.histories.map((h) => ({
        ...h,
        changedAt: h.changedAt.toISOString(),
      })),
      periodontal: odontogram.periodontal.map((p) => ({
        ...p,
        recordedAt: p.recordedAt.toISOString(),
      })),
      conditionCatalog: DENTAL_CONDITION_CATALOG,
    };
  }

  async upsertOdontogram(
    clinicId: string,
    patientIdOrCode: string,
    dto: UpsertOdontogramDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Patient" WHERE id=${patient.id} AND "clinicId"=${clinicId} FOR UPDATE`);
      const existing = await this.ensureOdontogram(tx, clinicId, patient.id, actor, dto.dentitionType);
      const updated = await tx.patientOdontogram.update({
        where: { id: existing.id },
        data: {
          ...(dto.dentitionType ? { dentitionType: dto.dentitionType } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes } : {}),
          ...(dto.markExamined ? { lastExaminedAt: new Date() } : {}),
          treatingDoctorId: actor?.id || existing.treatingDoctorId,
          treatingDoctorName: actor?.fullName || existing.treatingDoctorName,
        },
      });
      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: existing.id,
          patientId: patient.id,
          surfaces: [],
          action: 'CHART_UPDATED',
          previousValue: { dentitionType: existing.dentitionType, notes: existing.notes },
          newValue: { dentitionType: updated.dentitionType, notes: updated.notes },
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'System',
        },
      });
    });

    return this.getOdontogram(clinicId, patient.id);
  }

  async getToothDetails(clinicId: string, patientIdOrCode: string, toothNumber: number) {
    if (!ALL_FDI_TEETH.includes(toothNumber)) {
      throw new BadRequestException(`Invalid FDI tooth number: ${toothNumber}.`);
    }
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const odontogram = await this.prisma.patientOdontogram.findUnique({
      where: { clinicId_patientId: { clinicId, patientId: patient.id } },
    });
    if (!odontogram) {
      return {
        toothNumber,
        toothType: getFdiToothType(toothNumber),
        validSurfaces: getValidSurfacesForTooth(toothNumber),
        conditions: [],
        treatments: [],
        histories: [],
        periodontal: [],
      };
    }

    const [conditions, treatments, histories, periodontal] = await Promise.all([
      this.prisma.odontogramCondition.findMany({
        where: { clinicId, odontogramId: odontogram.id, toothNumber },
        orderBy: { diagnosedAt: 'desc' },
      }),
      this.prisma.odontogramTreatment.findMany({
        where: { clinicId, odontogramId: odontogram.id, toothNumber },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.odontogramHistory.findMany({
        where: { clinicId, odontogramId: odontogram.id, toothNumber },
        orderBy: { changedAt: 'desc' },
      }),
      this.prisma.periodontalEntry.findMany({
        where: { clinicId, odontogramId: odontogram.id, toothNumber },
        orderBy: { recordedAt: 'desc' },
      }),
    ]);

    return {
      toothNumber,
      toothType: getFdiToothType(toothNumber),
      validSurfaces: getValidSurfacesForTooth(toothNumber),
      conditions,
      treatments: treatments.map((t) => this.serializeTreatment(t)),
      histories,
      periodontal,
    };
  }

  async addCondition(
    clinicId: string,
    patientIdOrCode: string,
    dto: AddOdontogramConditionDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const def = findConditionDefinition(dto.conditionCode);
    const conditionCode = def?.code || dto.conditionCode.trim().toUpperCase();
    const conditionName = dto.conditionName?.trim() || def?.name || dto.conditionCode.trim();
    const category = dto.category?.trim() || def?.category || 'Pathology';
    const colorHex = dto.colorHex?.trim() || def?.colorHex || '#dc2626';
    const surfaces = this.normalizeSurfaces(dto.toothNumber, dto.surfaces);
    const toothType = getFdiToothType(dto.toothNumber);

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Patient" WHERE id=${patient.id} AND "clinicId"=${clinicId} FOR UPDATE`);
      await this.validateLinkedEntities(tx, clinicId, patient.id, {
        appointmentId: dto.appointmentId,
      });
      const odontogram = await this.ensureOdontogram(tx, clinicId, patient.id, actor);
      const now = new Date();
      const targetState = dto.clinicalState || 'EXISTING';

      let created: any;
      if (targetState === 'COMPLETED') {
        const existingCompleted = await tx.odontogramCondition.findMany({
          where: {
            clinicId,
            odontogramId: odontogram.id,
            toothNumber: dto.toothNumber,
          },
        });
        const targetSig = this.surfacesSignature(surfaces);
        const dup = existingCompleted.find(
          (c: any) =>
            c.conditionCode === conditionCode &&
            c.clinicalState === 'COMPLETED' &&
            c.status === 'ACTIVE' &&
            this.surfacesSignature(c.surfaces || []) === targetSig,
        );
        if (dup) {
          created = await tx.odontogramCondition.update({
            where: { id: dup.id },
            data: {
              notes: dto.notes?.trim() || dup.notes,
              appointmentId: dto.appointmentId || dup.appointmentId || null,
              diagnosedById: actor?.id || dup.diagnosedById,
              diagnosedByName: actor?.fullName || dup.diagnosedByName || 'Dentist',
              diagnosedAt: now,
            },
          });
        }
      }

      const wasDuplicateReused = Boolean(created);
      if (!created) {
        created = await tx.odontogramCondition.create({
          data: {
            clinicId,
            odontogramId: odontogram.id,
            patientId: patient.id,
            toothNumber: dto.toothNumber,
            toothType,
            conditionCode,
            conditionName,
            category,
            surfaces,
            clinicalState: targetState,
            status: 'ACTIVE',
            severity: dto.severity || null,
            colorHex,
            notes: dto.notes?.trim() || null,
            appointmentId: dto.appointmentId || null,
            diagnosedById: actor?.id || null,
            diagnosedByName: actor?.fullName || 'Dentist',
            diagnosedAt: now,
          },
        });
      }

      await tx.patientOdontogram.update({
        where: { id: odontogram.id },
        data: {
          lastExaminedAt: now,
          treatingDoctorId: actor?.id || odontogram.treatingDoctorId,
          treatingDoctorName: actor?.fullName || odontogram.treatingDoctorName,
        },
      });

      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: odontogram.id,
          patientId: patient.id,
          toothNumber: dto.toothNumber,
          surfaces,
          action: wasDuplicateReused ? 'CONDITION_UPDATED' : 'CONDITION_ADDED',
          previousValue: Prisma.JsonNull,
          newValue: {
            conditionId: created.id,
            conditionCode,
            conditionName,
            surfaces,
            clinicalState: created.clinicalState,
            notes: created.notes,
          },
          appointmentId: dto.appointmentId || null,
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'Dentist',
          notes: created.notes,
        },
      });

      return {
        ...created,
        diagnosedAt: created.diagnosedAt.toISOString(),
        createdAt: created.createdAt.toISOString(),
        updatedAt: created.updatedAt.toISOString(),
      };
    });
  }

  async updateCondition(
    clinicId: string,
    patientIdOrCode: string,
    conditionId: string,
    dto: UpdateOdontogramConditionDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.odontogramCondition.findFirst({
        where: { id: conditionId, clinicId, patientId: patient.id },
      });
      if (!existing) {
        throw new NotFoundException(`Odontogram condition "${conditionId}" not found.`);
      }
      await this.validateLinkedEntities(tx, clinicId, patient.id, {
        appointmentId: dto.appointmentId,
      });

      const nextSurfaces = dto.surfaces
        ? this.normalizeSurfaces(existing.toothNumber, dto.surfaces)
        : existing.surfaces;
      const nextState = dto.clinicalState || existing.clinicalState;
      const nextStatus = dto.status || existing.status;

      if (nextState === 'COMPLETED' && nextStatus === 'ACTIVE') {
        const siblings = await tx.odontogramCondition.findMany({
          where: {
            clinicId,
            odontogramId: existing.odontogramId,
            toothNumber: existing.toothNumber,
          },
        });
        const targetSig = this.surfacesSignature(nextSurfaces);
        const dup = siblings.find(
          (c: any) =>
            c.id !== existing.id &&
            c.conditionCode === existing.conditionCode &&
            c.clinicalState === 'COMPLETED' &&
            c.status === 'ACTIVE' &&
            this.surfacesSignature(c.surfaces || []) === targetSig,
        );
        if (dup) {
          throw new BadRequestException(
            `An active completed "${existing.conditionCode}" record already exists for tooth #${existing.toothNumber} on matching surfaces.`,
          );
        }
      }

      const updated = await tx.odontogramCondition.update({
        where: { id: existing.id },
        data: {
          surfaces: nextSurfaces,
          ...(dto.clinicalState ? { clinicalState: dto.clinicalState } : {}),
          ...(dto.status ? { status: dto.status } : {}),
          ...(dto.severity !== undefined ? { severity: dto.severity } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
        },
      });

      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: existing.odontogramId,
          patientId: patient.id,
          toothNumber: existing.toothNumber,
          surfaces: nextSurfaces,
          action: dto.status === 'ARCHIVED' ? 'CONDITION_ARCHIVED' : 'CONDITION_UPDATED',
          previousValue: {
            surfaces: existing.surfaces,
            clinicalState: existing.clinicalState,
            status: existing.status,
            notes: existing.notes,
          },
          newValue: {
            surfaces: updated.surfaces,
            clinicalState: updated.clinicalState,
            status: updated.status,
            notes: updated.notes,
          },
          appointmentId: dto.appointmentId || existing.appointmentId || null,
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'Dentist',
          notes: updated.notes,
        },
      });

      return {
        ...updated,
        diagnosedAt: updated.diagnosedAt.toISOString(),
        createdAt: updated.createdAt.toISOString(),
        updatedAt: updated.updatedAt.toISOString(),
      };
    });
  }

  async addTreatment(
    clinicId: string,
    patientIdOrCode: string,
    dto: AddOdontogramTreatmentDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const surfaces = this.normalizeSurfaces(dto.toothNumber, dto.surfaces);

    const plannedDate = this.parseDateOrThrow(dto.plannedDate, 'plannedDate');

    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM "Patient" WHERE id=${patient.id} AND "clinicId"=${clinicId} FOR UPDATE`);
      await this.validateLinkedEntities(tx, clinicId, patient.id, {
        appointmentId: dto.appointmentId,
        treatmentPlanId: dto.treatmentPlanId,
      });
      const odontogram = await this.ensureOdontogram(tx, clinicId, patient.id, actor);

      const created = await tx.odontogramTreatment.create({
        data: {
          clinicId,
          odontogramId: odontogram.id,
          patientId: patient.id,
          toothNumber: dto.toothNumber,
          surfaces,
          treatmentPlanId: dto.treatmentPlanId || null,
          appointmentId: dto.appointmentId || null,
          procedureCode: dto.procedureCode?.trim() || null,
          procedureName: dto.procedureName.trim(),
          category: dto.category?.trim() || null,
          priority: dto.priority || 'MEDIUM',
          estimatedCost: new Prisma.Decimal(dto.estimatedCost ?? 0),
          treatmentStatus: 'PLANNED', // Never auto-completed on creation
          plannedDate,
          notes: dto.notes?.trim() || null,
        },
      });

      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: odontogram.id,
          patientId: patient.id,
          toothNumber: dto.toothNumber,
          surfaces,
          action: 'TREATMENT_PLANNED',
          previousValue: Prisma.JsonNull,
          newValue: {
            treatmentId: created.id,
            procedureName: created.procedureName,
            surfaces,
            estimatedCost: Number(created.estimatedCost),
            treatmentStatus: 'PLANNED',
          },
          appointmentId: dto.appointmentId || null,
          treatmentId: created.id,
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'Dentist',
          notes: created.notes,
        },
      });

      return this.serializeTreatment(created);
    });
  }

  async updateTreatment(
    clinicId: string,
    patientIdOrCode: string,
    treatmentId: string,
    dto: UpdateOdontogramTreatmentDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const parsedPlanned =
      dto.plannedDate !== undefined
        ? (dto.plannedDate ? this.parseDateOrThrow(dto.plannedDate, 'plannedDate') : null)
        : undefined;
    const parsedCompleted = dto.completedDate
      ? this.parseDateOrThrow(dto.completedDate, 'completedDate')
      : undefined;

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.odontogramTreatment.findFirst({
        where: { id: treatmentId, clinicId, patientId: patient.id },
      });
      if (!existing) {
        throw new NotFoundException(`Odontogram treatment "${treatmentId}" not found.`);
      }

      await this.validateLinkedEntities(tx, clinicId, patient.id, {
        appointmentId: dto.appointmentId,
        invoiceId: dto.invoiceId,
      });

      // Prevent duplicate billing for the same completed procedure
      if (dto.invoiceId && existing.invoiceId && dto.invoiceId !== existing.invoiceId) {
        throw new BadRequestException('This completed procedure is already linked to an invoice.');
      }
      if (dto.invoiceId && existing.treatmentStatus !== 'COMPLETED') {
        throw new BadRequestException('Only completed procedures can be linked to an invoice.');
      }

      // Clinical data safety: never silently delete/overwrite completed history
      if (existing.treatmentStatus === 'COMPLETED' && dto.treatmentStatus === 'CANCELLED') {
        throw new BadRequestException('Completed treatment history cannot be silently cancelled. Record a correction entry instead.');
      }

      const nextStatus = dto.treatmentStatus || existing.treatmentStatus;
      if (
        dto.treatmentStatus &&
        dto.treatmentStatus !== existing.treatmentStatus &&
        (nextStatus === 'IN_PROGRESS' || nextStatus === 'COMPLETED')
      ) {
        await surgeryConsentPolicy(tx, clinicId, patient.id, {
          category: existing.category || undefined,
          procedureName: existing.procedureName,
        });
      }

      const isTransitioningToCompleted =
        existing.treatmentStatus !== 'COMPLETED' && nextStatus === 'COMPLETED';
      const nextSurfaces = dto.surfaces
        ? this.normalizeSurfaces(existing.toothNumber, dto.surfaces)
        : existing.surfaces;
      const completedDate = isTransitioningToCompleted
        ? (parsedCompleted || new Date())
        : existing.completedDate;

      const updated = await tx.odontogramTreatment.update({
        where: { id: existing.id },
        data: {
          treatmentStatus: nextStatus,
          surfaces: nextSurfaces,
          ...(dto.priority ? { priority: dto.priority } : {}),
          ...(dto.estimatedCost !== undefined ? { estimatedCost: new Prisma.Decimal(dto.estimatedCost) } : {}),
          ...(parsedPlanned !== undefined ? { plannedDate: parsedPlanned } : {}),
          ...(dto.appointmentId !== undefined ? { appointmentId: dto.appointmentId } : {}),
          ...(dto.invoiceId !== undefined ? { invoiceId: dto.invoiceId } : {}),
          ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
          ...(isTransitioningToCompleted
            ? {
                completedDate,
                performedById: actor?.id || null,
                performedByName: actor?.fullName || 'Dentist',
              }
            : {}),
        },
      });

      // When explicitly marked COMPLETED, update current clinical chart without duplicating identical completed conditions
      if (isTransitioningToCompleted) {
        const resultingCode =
          dto.resultingConditionCode || this.inferConditionFromProcedure(existing.procedureName);
        if (resultingCode) {
          const def = findConditionDefinition(resultingCode);
          const resolvedCode = def?.code || resultingCode;
          const targetSig = this.surfacesSignature(nextSurfaces);
          const existingCompleted = await tx.odontogramCondition.findMany({
            where: {
              clinicId,
              odontogramId: existing.odontogramId,
              toothNumber: existing.toothNumber,
            },
          });
          const duplicateCondition = existingCompleted.find(
            (c: any) =>
              c.conditionCode === resolvedCode &&
              c.clinicalState === 'COMPLETED' &&
              c.status === 'ACTIVE' &&
              this.surfacesSignature(c.surfaces || []) === targetSig,
          );
          const completionNote = `Completed: ${existing.procedureName}${dto.notes ? ` — ${dto.notes}` : ''}`;

          if (duplicateCondition) {
            await tx.odontogramCondition.update({
              where: { id: duplicateCondition.id },
              data: {
                notes: completionNote,
                appointmentId: dto.appointmentId || existing.appointmentId || duplicateCondition.appointmentId || null,
                diagnosedById: actor?.id || duplicateCondition.diagnosedById,
                diagnosedByName: actor?.fullName || duplicateCondition.diagnosedByName || 'Dentist',
                diagnosedAt: completedDate || new Date(),
              },
            });
          } else {
            await tx.odontogramCondition.create({
              data: {
                clinicId,
                odontogramId: existing.odontogramId,
                patientId: patient.id,
                toothNumber: existing.toothNumber,
                toothType: getFdiToothType(existing.toothNumber),
                conditionCode: resolvedCode,
                conditionName: def?.name || existing.procedureName,
                category: def?.category || 'Restorative',
                surfaces: nextSurfaces,
                clinicalState: 'COMPLETED',
                status: 'ACTIVE',
                colorHex: def?.colorHex || '#2563eb',
                notes: completionNote,
                appointmentId: dto.appointmentId || existing.appointmentId || null,
                diagnosedById: actor?.id || null,
                diagnosedByName: actor?.fullName || 'Dentist',
                diagnosedAt: completedDate || new Date(),
              },
            });
          }
        }
      }

      const action = isTransitioningToCompleted
        ? 'TREATMENT_COMPLETED'
        : dto.invoiceId && !existing.invoiceId
          ? 'TREATMENT_BILLED'
          : 'TREATMENT_UPDATED';

      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: existing.odontogramId,
          patientId: patient.id,
          toothNumber: existing.toothNumber,
          surfaces: nextSurfaces,
          action,
          previousValue: {
            treatmentStatus: existing.treatmentStatus,
            invoiceId: existing.invoiceId,
            notes: existing.notes,
          },
          newValue: {
            treatmentStatus: updated.treatmentStatus,
            completedDate: updated.completedDate ? updated.completedDate.toISOString() : null,
            invoiceId: updated.invoiceId,
            notes: updated.notes,
          },
          appointmentId: updated.appointmentId || null,
          treatmentId: updated.id,
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'Dentist',
          notes: updated.notes,
        },
      });

      return this.serializeTreatment(updated);
    });
  }

  async getTreatments(clinicId: string, patientIdOrCode: string) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const rows = await this.prisma.odontogramTreatment.findMany({
      where: { clinicId, patientId: patient.id },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => this.serializeTreatment(r));
  }

  async getHistory(clinicId: string, patientIdOrCode: string, toothNumber?: number) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    const rows = await this.prisma.odontogramHistory.findMany({
      where: {
        clinicId,
        patientId: patient.id,
        ...(toothNumber ? { toothNumber } : {}),
      },
      orderBy: { changedAt: 'desc' },
      take: 300,
    });
    return rows.map((r) => ({ ...r, changedAt: r.changedAt.toISOString() }));
  }

  async savePeriodontalEntry(
    clinicId: string,
    patientIdOrCode: string,
    dto: SavePeriodontalEntryDto,
    actor?: AuthenticatedUser,
  ) {
    const patient = await this.resolvePatient(clinicId, patientIdOrCode);
    return this.prisma.$transaction(async (tx) => {
      const odontogram = await this.ensureOdontogram(tx, clinicId, patient.id, actor);
      const entry = await tx.periodontalEntry.create({
        data: {
          clinicId,
          odontogramId: odontogram.id,
          patientId: patient.id,
          toothNumber: dto.toothNumber,
          pocketDepths: dto.pocketDepths ?? Prisma.JsonNull,
          gingivalMargins: dto.gingivalMargins ?? Prisma.JsonNull,
          cal: dto.cal ?? Prisma.JsonNull,
          bleedingOnProbing: Boolean(dto.bleedingOnProbing),
          recession: dto.recession ?? null,
          mobility: dto.mobility ?? null,
          furcation: dto.furcation ?? null,
          plaque: Boolean(dto.plaque),
          calculus: Boolean(dto.calculus),
          notes: dto.notes?.trim() || null,
          recordedById: actor?.id || null,
          recordedByName: actor?.fullName || 'Dentist',
        },
      });
      await tx.odontogramHistory.create({
        data: {
          clinicId,
          odontogramId: odontogram.id,
          patientId: patient.id,
          toothNumber: dto.toothNumber,
          surfaces: [],
          action: 'PERIODONTAL_RECORDED',
          newValue: {
            bleedingOnProbing: entry.bleedingOnProbing,
            mobility: entry.mobility,
            furcation: entry.furcation,
            pocketDepths: dto.pocketDepths || null,
          },
          changedById: actor?.id || null,
          changedByName: actor?.fullName || 'Dentist',
          notes: entry.notes,
        },
      });
      return { ...entry, recordedAt: entry.recordedAt.toISOString() };
    });
  }
}
