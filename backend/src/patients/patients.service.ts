import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { CreatePatientDto } from './dto/create-patient.dto.js';
import { UpdatePatientDto } from './dto/update-patient.dto.js';
import { PatientQueryDto } from './dto/patient-query.dto.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';

@Injectable()
export class PatientsService {
  constructor(private prisma: PrismaService) {}

  private calculateAge(dob: Date): number {
    const now = new Date();
    let years = now.getFullYear() - dob.getFullYear();
    const monthDiff = now.getMonth() - dob.getMonth();
    if (monthDiff < 0 || (monthDiff === 0 && now.getDate() < dob.getDate())) {
      years -= 1;
    }
    return Math.max(0, years);
  }

  private serializePatient(patient: any) {
    const hasDob = patient.dateOfBirth !== null && patient.dateOfBirth !== undefined;
    const dob = hasDob
      ? patient.dateOfBirth instanceof Date
        ? patient.dateOfBirth
        : new Date(patient.dateOfBirth)
      : null;
    const validDob = Boolean(dob && !Number.isNaN(dob.getTime()));
    const ageValue = validDob
      ? this.calculateAge(dob!)
      : patient.age !== null && patient.age !== undefined
        ? Number(patient.age)
        : null;

    return {
      id: patient.id,
      clinicId: patient.clinicId,
      patientCode: patient.patientCode,
      firstName: patient.firstName,
      lastName: patient.lastName,
      fullName: `${patient.firstName} ${patient.lastName}`.trim(),
      dateOfBirth: validDob ? dob!.toISOString().slice(0, 10) : null,
      age: ageValue !== null && !Number.isNaN(ageValue) ? String(ageValue) : '',
      gender: patient.gender.toLowerCase(),
      mobile: patient.mobile,
      countryCode: patient.countryCode || '+91',
      email: patient.email || '',
      city: patient.city || '',
      state: patient.state || '',
      postalCode: patient.postalCode || '',
      address: patient.address || '',
      emergencyName: patient.emergencyName || '',
      emergencyPhone: patient.emergencyPhone || '',
      relationship: patient.relationship || '',
      medicalSafetyAlerts: patient.medicalSafetyAlerts || null,
      isActive: patient.isActive, legalHold: patient.legalHold, retentionArchivedAt: patient.retentionArchivedAt,
      createdAt: patient.createdAt.toISOString(),
      updatedAt: patient.updatedAt.toISOString(),
      appointments: patient.appointments,
    };
  }

  async listPatients(clinicId: string, query: PatientQueryDto) {
    const where: any = {
      clinicId,
      ...(!query.includeArchived && { isActive: true }),
    };

    if (query.search?.trim()) {
      const s = query.search.trim();
      where.OR = [
        { firstName: { contains: s, mode: 'insensitive' } },
        { lastName: { contains: s, mode: 'insensitive' } },
        { mobile: { contains: s } },
        { patientCode: { contains: s, mode: 'insensitive' } },
      ];
    }

    if (query.alertsOnly) {
      where.medicalSafetyAlerts = { not: null };
    }

    const DEFAULT_LIMIT = 200;
    const MAX_LIMIT = 500;
    const take = Math.min(Math.max(Number(query.limit) || DEFAULT_LIMIT, 1), MAX_LIMIT);
    const page = Math.max(Number(query.page) || 1, 1);
    const skip = (page - 1) * take;

    if (query.paginated) {
      const [patients, total] = await Promise.all([
        this.prisma.patient.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip,
          take,
        }),
        this.prisma.patient.count({ where }),
      ]);

      return {
        data: patients.map((p) => this.serializePatient(p)),
        total,
        page,
        limit: take,
        totalPages: Math.max(1, Math.ceil(total / take)),
      };
    }

    const patients = await this.prisma.patient.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      skip,
      take,
    });

    return patients.map((p) => this.serializePatient(p));
  }

  async getPatient(clinicId: string, id: string) {
    const patient = await this.prisma.patient.findFirst({
      where: {
        clinicId,
        OR: [{ id }, { patientCode: id }],
      },
      include: {
        appointments: {
          orderBy: { startTime: 'desc' },
          take: 10,
        },
      },
    });

    if (!patient) {
      throw new NotFoundException('Patient record not found.');
    }

    const conflicting = await this.prisma.patient.findFirst({ where: { clinicId, id: { not: patient.id }, OR: [{ id: id }, { patientCode: id }] }, select: { id: true } });
    if (conflicting && conflicting.id !== patient.id) throw new NotFoundException('Ambiguous patient identity. Correct the conflicting patient code before proceeding.');
    return this.serializePatient(patient);
  }

  async generateNextPatientCode(clinicId: string, client: Prisma.TransactionClient | PrismaService = this.prisma): Promise<string> {
    const existing = await client.patient.findMany({
      where: { clinicId },
      select: { patientCode: true },
    });

    const codeSet = new Set(existing.map((p) => p.patientCode.trim().toUpperCase()));
    let seq = 1;
    while (codeSet.has(`PAT-${String(seq).padStart(3, '0')}`)) {
      seq++;
    }
    return `PAT-${String(seq).padStart(3, '0')}`;
  }

  async createPatient(clinicId: string, dto: CreatePatientDto) {
    const rawDob = dto.dateOfBirth?.trim();
    const hasDob = Boolean(rawDob);
    const hasAge = dto.age !== undefined && dto.age !== null;
    if (!hasDob && !hasAge) {
      throw new BadRequestException('Date of birth or age in years is required.');
    }

    let dob: Date | null = null;
    if (hasDob) {
      dob = new Date(rawDob!);
      if (Number.isNaN(dob.getTime())) {
        throw new BadRequestException('Date of birth must be a valid date.');
      }
    }

    if (hasAge && (!Number.isInteger(dto.age!) || dto.age! < 0 || dto.age! > 130)) {
      throw new BadRequestException('Age must be an integer between 0 and 130.');
    }

    return this.prisma.$transaction(async tx => {
    const clinics = await tx.$queryRaw<{ id: string }[]>(Prisma.sql`SELECT id FROM "Clinic" WHERE id = ${clinicId} FOR UPDATE`);
    if (!clinics.length) throw new NotFoundException('Clinic not found.');
    let code = dto.patientCode?.trim();
    if (!code) {
      code = await this.generateNextPatientCode(clinicId, tx);
    } else {
      const existingCode = await tx.patient.findUnique({
        where: {
          clinicId_patientCode: {
            clinicId,
            patientCode: code,
          },
        },
      });

      if (existingCode) {
        code = await this.generateNextPatientCode(clinicId, tx);
      }
    }

    const created = await tx.patient.create({
      data: {
        clinicId,
        patientCode: code,
        firstName: dto.firstName.trim(),
        lastName: dto.lastName.trim(),
        dateOfBirth: dob,
        age: hasAge ? dto.age! : null,
        gender: dto.gender || 'UNDISCLOSED',
        mobile: dto.mobile.trim(),
        countryCode: dto.countryCode?.trim() || '+91',
        email: dto.email?.trim() || null,
        city: dto.city?.trim() || null,
        state: dto.state?.trim() || null,
        postalCode: dto.postalCode?.trim() || null,
        address: dto.address?.trim() || null,
        emergencyName: dto.emergencyName?.trim() || null,
        emergencyPhone: dto.emergencyPhone?.trim() || null,
        relationship: dto.relationship?.trim() || null,
        medicalSafetyAlerts: dto.medicalSafetyAlerts || null,
        isActive: true,
      },
    });

    return this.serializePatient(created);
    }, { maxWait: 10000, timeout: 20000 });
  }

  private formatMedicalAlertValue(
    alerts: unknown,
    key: 'allergies' | 'medications' | 'conditions',
  ): string {
    const src =
      alerts && typeof alerts === 'object' && !Array.isArray(alerts)
        ? (alerts as Record<string, unknown>)
        : {};
    const rawAnswer = src[`${key}Answer`];
    const rawDetail = typeof src[key] === 'string' ? src[key].trim() : '';
    const answer =
      rawAnswer === 'yes' || rawAnswer === 'no' || rawAnswer === 'unknown'
        ? rawAnswer
        : src[key] === false
          ? 'no'
          : src[key] === true || rawDetail
            ? 'yes'
            : 'unknown';
    if (answer === 'yes') return rawDetail ? `Yes: ${rawDetail}` : 'Yes';
    if (answer === 'no') return 'No';
    return 'Unknown';
  }

  private diffMedicalHistory(prevAlerts: unknown, nextAlerts: unknown) {
    const fields: Array<{ key: 'allergies' | 'medications' | 'conditions'; label: string }> = [
      { key: 'allergies', label: 'Allergies' },
      { key: 'medications', label: 'Medications' },
      { key: 'conditions', label: 'Conditions' },
    ];
    return fields
      .map(({ key, label }) => {
        const previousValue = this.formatMedicalAlertValue(prevAlerts, key);
        const newValue = this.formatMedicalAlertValue(nextAlerts, key);
        return { field: label, previousValue, newValue };
      })
      .filter((entry) => entry.previousValue !== entry.newValue);
  }

  async getMedicalHistoryLog(clinicId: string, id: string) {
    const patient = await this.getPatient(clinicId, id);
    if (!this.prisma.auditEvent?.findMany) return [];
    const rows = await this.prisma.auditEvent.findMany({
      where: { clinicId, action: 'MEDICAL_HISTORY_UPDATED' },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
    return rows
      .filter((row: any) => (row.metadata as any)?.patientId === patient.id)
      .map((row: any) => ({
        id: row.id,
        changedAt: row.createdAt,
        changedBy: row.actorName,
        actorRole: row.actorRole,
        changes: Array.isArray((row.metadata as any)?.changes) ? (row.metadata as any).changes : [],
      }));
  }

  async updatePatient(clinicId: string, id: string, dto: UpdatePatientDto, actor?: AuthenticatedUser) {
    const patient = await this.getPatient(clinicId, id);
    let parsedDob: Date | undefined;
    if (dto.dateOfBirth !== undefined) {
      const trimmedDob = typeof dto.dateOfBirth === 'string' ? dto.dateOfBirth.trim() : '';
      if (!trimmedDob) {
        throw new BadRequestException('Invalid dateOfBirth.');
      }
      const candidate = new Date(trimmedDob);
      if (Number.isNaN(candidate.getTime())) {
        throw new BadRequestException('Invalid dateOfBirth.');
      }
      parsedDob = candidate;
    }
    const medicalChanges =
      dto.medicalSafetyAlerts !== undefined
        ? this.diffMedicalHistory(patient.medicalSafetyAlerts, dto.medicalSafetyAlerts)
        : [];

    const updated = await this.prisma.patient.update({
      where: { id: patient.id },
      data: {
        ...(dto.firstName && { firstName: dto.firstName.trim() }),
        ...(dto.lastName && { lastName: dto.lastName.trim() }),
        ...(parsedDob !== undefined && { dateOfBirth: parsedDob, ...(dto.age === undefined ? { age: null } : {}) }),
        ...(dto.age !== undefined && { age: dto.age }),
        ...(dto.gender && { gender: dto.gender }),
        ...(dto.mobile && { mobile: dto.mobile.trim() }),
        ...(dto.countryCode && { countryCode: dto.countryCode.trim() }),
        ...(dto.email !== undefined && { email: dto.email?.trim() || null }),
        ...(dto.city !== undefined && { city: dto.city?.trim() || null }),
        ...(dto.state !== undefined && { state: dto.state?.trim() || null }),
        ...(dto.postalCode !== undefined && { postalCode: dto.postalCode?.trim() || null }),
        ...(dto.address !== undefined && { address: dto.address?.trim() || null }),
        ...(dto.emergencyName !== undefined && { emergencyName: dto.emergencyName?.trim() || null }),
        ...(dto.emergencyPhone !== undefined && { emergencyPhone: dto.emergencyPhone?.trim() || null }),
        ...(dto.relationship !== undefined && { relationship: dto.relationship?.trim() || null }),
        ...(dto.medicalSafetyAlerts !== undefined && { medicalSafetyAlerts: dto.medicalSafetyAlerts }),
      },
    });

    if (medicalChanges.length > 0 && this.prisma.auditEvent?.create) {
      await this.prisma.auditEvent.create({
        data: {
          id: randomUUID(),
          clinicId,
          module: 'Clinical',
          action: 'MEDICAL_HISTORY_UPDATED',
          actorId: actor?.id || null,
          actorName: actor?.fullName || 'Clinic Staff',
          actorRole: actor?.role || 'STAFF',
          description: `Updated medical history for ${patient.firstName} ${patient.lastName}: ${medicalChanges.map((c) => c.field).join(', ')}`,
          severity: 'info',
          outcome: 'SUCCESS',
          metadata: {
            patientId: patient.id,
            patientCode: patient.patientCode,
            changes: medicalChanges,
          },
        },
      });
    }

    return this.serializePatient(updated);
  }

  async setLegalHold(clinicId: string, id: string, legalHold: boolean) {
    const patient = await this.getPatient(clinicId, id);
    await this.prisma.patient.update({ where: { id: patient.id, clinicId }, data: { legalHold } });
    return { success: true, legalHold };
  }

  async archivePatient(clinicId: string, id: string) {
    const patient = await this.getPatient(clinicId, id);

    const archived = await this.prisma.patient.update({
      where: { id: patient.id },
      data: { isActive: false },
    });

    return {
      message: 'Patient record archived successfully.',
      patient: this.serializePatient(archived),
    };
  }
}

