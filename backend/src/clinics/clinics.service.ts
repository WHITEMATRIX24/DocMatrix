import { assertNewPassword } from '../auth/password.policy.js';
import { ClinicalConfigDto } from './dto/clinical-config.dto.js';
import { practitionerWhere } from '../common/practitioner.policy.js';
import { Injectable, Inject, NotFoundException, ConflictException, BadRequestException, ForbiddenException } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import fs from 'fs';
import path from 'path';
import { PrismaService } from '../prisma/prisma.service.js';
import { UpdateClinicDto } from './dto/update-clinic.dto.js';
import { CreateStaffDto } from './dto/create-staff.dto.js';
import { UpdateStaffDto } from './dto/update-staff.dto.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { assignableStaffRoles, assertAssignableStaffRole, assertManageableStaff } from './staff-management.policy.js';
import { ensurePrimaryBranch, lockBranch, lockStaff } from './branch.util.js';
import { Prisma, StaffRole } from '@prisma/client';

const STAFF_SELECT = {
  id: true, email: true, fullName: true, phone: true, role: true,
  isActive: true, isPrimaryContact: true, createdAt: true, updatedAt: true,
  branchId: true, branch: { select: { id: true, name: true } },
} as const;

/** Branch Admins only ever reach staff of their own branch. */
const branchScope = (actor: AuthenticatedUser) =>
  actor.role === StaffRole.BRANCH_ADMIN ? { branchId: actor.branchId! } : {};

interface ClinicExtendedSettings {
  displayName?: string;
  registrationNumber?: string;
  gstin?: string;
  website?: string;
  logoUrl?: string;
  workingHours?: {
    weekdays: string;
    saturday: string;
    sunday: string;
  };
  retentionAdult?: string;
  retentionMinor?: string;
}

interface SecurityAuditEvent {
  id: string;
  timestamp: string;
  module: 'Security';
  action: string;
  actorName: string;
  actorRole: string;
  description: string;
  severity: 'info' | 'warn' | 'success';
}

@Injectable()
export class ClinicsService {
  private storageDir = path.resolve(process.cwd(), 'storage');

  constructor(
    @Inject(PrismaService) private prisma: PrismaService,
    @Inject(AuditLogService) private auditLog: AuditLogService,
  ) {
    this.ensureStorageDirectories();
  }

  private ensureStorageDirectories() {
    try {
      const dirs = [
        path.join(this.storageDir, 'clinic-settings'),
        path.join(this.storageDir, 'clinical-config'),
        path.join(this.storageDir, 'security-audits'),
      ];
      for (const d of dirs) {
        if (!fs.existsSync(d)) {
          fs.mkdirSync(d, { recursive: true });
        }
      }
    } catch {
      // Graceful fallback
    }
  }

  private getSettingsFilePath(clinicId: string): string {
    return path.join(this.storageDir, 'clinic-settings', `${clinicId}.json`);
  }

  private getClinicalConfigFilePath(clinicId: string): string {
    return path.join(this.storageDir, 'clinical-config', `${clinicId}.json`);
  }

  private getSecurityAuditFilePath(clinicId: string): string {
    return path.join(this.storageDir, 'security-audits', `${clinicId}.json`);
  }

  private readSettings(clinicId: string): ClinicExtendedSettings {
    try {
      const file = this.getSettingsFilePath(clinicId);
      if (fs.existsSync(file)) {
        return JSON.parse(fs.readFileSync(file, 'utf-8'));
      }
    } catch {}
    return {};
  }

  private writeSettings(clinicId: string, settings: ClinicExtendedSettings): void {
    try {
      this.ensureStorageDirectories();
      const file = this.getSettingsFilePath(clinicId);
      fs.writeFileSync(file, JSON.stringify(settings, null, 2), 'utf-8');
    } catch {}
  }

  async getClinic(clinicId: string) {
    const clinic = await this.prisma.clinic.findUnique({
      where: { id: clinicId },
      include: {
        _count: {
          select: {
            users: true,
            patients: true,
            appointments: true,
          },
        },
      },
    });

    if (!clinic) {
      throw new NotFoundException('Clinic not found.');
    }

    const settings = (clinic.extendedSettings || {}) as unknown as ClinicExtendedSettings;

    return {
      ...clinic,
      displayName: settings.displayName || clinic.name,
      registrationNumber: settings.registrationNumber || '',
      gstin: settings.gstin || '',
      website: settings.website || '',
      logoUrl: settings.logoUrl || '',
      workingHours: settings.workingHours || {
        weekdays: '09:00 AM - 08:00 PM',
        saturday: '09:00 AM - 06:00 PM',
        sunday: '10:00 AM - 02:00 PM (Emergency only)',
      },
      retentionAdult: settings.retentionAdult || '7',
      retentionMinor: settings.retentionMinor || '25',
    };
  }

  async updateClinic(clinicId: string, dto: UpdateClinicDto) {
    const currentClinic = await this.getClinic(clinicId);

    const currentSettings = currentClinic.extendedSettings as unknown as ClinicExtendedSettings || {};
    const newSettings: ClinicExtendedSettings = {
      ...currentSettings,
      ...(dto.displayName !== undefined && { displayName: dto.displayName.trim() }),
      ...(dto.registrationNumber !== undefined && { registrationNumber: dto.registrationNumber.trim() }),
      ...(dto.gstin !== undefined && { gstin: dto.gstin.trim() }),
      ...(dto.website !== undefined && { website: dto.website.trim() }),
      ...(dto.logoUrl !== undefined && { logoUrl: dto.logoUrl.trim() }),
      ...(dto.workingHours !== undefined && { workingHours: dto.workingHours }),
      ...(dto.retentionAdult !== undefined && { retentionAdult: dto.retentionAdult }),
      ...(dto.retentionMinor !== undefined && { retentionMinor: dto.retentionMinor }),
    };

    const updated = await this.prisma.clinic.update({
      where: { id: clinicId },
      data: {
        extendedSettings: newSettings as any,
        ...(dto.name && { name: dto.name.trim() }),
        ...(dto.phone && { phone: dto.phone.trim() }),
        ...(dto.email && { email: dto.email.toLowerCase().trim() }),
        ...(dto.address !== undefined && { address: dto.address?.trim() || null }),
        ...(dto.city !== undefined && { city: dto.city?.trim() || null }),
        ...(dto.state !== undefined && { state: dto.state?.trim() || null }),
        ...(dto.country !== undefined && { country: dto.country?.trim() || 'India' }),
        ...(dto.postalCode !== undefined && { postalCode: dto.postalCode?.trim() || null }),
        ...(dto.timezone !== undefined && { timezone: dto.timezone?.trim() || 'Asia/Kolkata' }),
        ...(dto.currency !== undefined && { currency: dto.currency?.trim() || 'INR' }),
        ...(dto.practiceType !== undefined && { practiceType: dto.practiceType?.trim() || 'Solo' }),
      },
    });



    return {
      ...updated,
      displayName: newSettings.displayName || updated.name,
      registrationNumber: newSettings.registrationNumber || '',
      gstin: newSettings.gstin || '',
      website: newSettings.website || '',
      logoUrl: newSettings.logoUrl || '',
      workingHours: newSettings.workingHours || {
        weekdays: '09:00 AM - 08:00 PM',
        saturday: '09:00 AM - 06:00 PM',
        sunday: '10:00 AM - 02:00 PM (Emergency only)',
      },
      retentionAdult: newSettings.retentionAdult || '7',
      retentionMinor: newSettings.retentionMinor || '25',
    };
  }

  getClinicPractitioners(clinicId: string) {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    return this.prisma.user.findMany({
      where: { clinicId, ...practitionerWhere },
      select: { id: true, fullName: true, role: true, practitionerVerifiedAt: true, practitionerRegistration: true, isPrimaryContact: true }, orderBy: { fullName: 'asc' },
    });
  }

  /** `branch` is a branch id or "unassigned"; omitted means every branch in the actor's scope. */
  async getClinicStaff(clinicId: string, actor: AuthenticatedUser, branch?: string) {
    assignableStaffRoles(clinicId, actor);
    return this.prisma.user.findMany({
      where: { clinicId, ...(await this.staffListFilter(clinicId, actor, branch)) },
      select: STAFF_SELECT,
      orderBy: { createdAt: 'asc' },
    });
  }

  private async staffListFilter(clinicId: string, actor: AuthenticatedUser, branch?: string): Promise<Prisma.UserWhereInput> {
    if (branch !== undefined && typeof branch !== 'string') throw new BadRequestException('Select a single branch.');
    if (actor.role === StaffRole.BRANCH_ADMIN) {
      if (branch && branch !== actor.branchId) throw new NotFoundException('Branch not found in this clinic.');
      return branchScope(actor);
    }
    if (!branch) return {};
    // Organization Admins are organization-wide by design, so they are not "unassigned".
    if (branch === 'unassigned') return { branchId: null, role: { not: StaffRole.ORGANIZATION_ADMIN } };
    const found = await this.prisma.branch.findFirst({ where: { id: branch, clinicId }, select: { id: true } });
    if (!found) throw new NotFoundException('Branch not found in this clinic.');
    return { branchId: branch };
  }

  /** The branch must belong to this clinic and be active; it stays locked until the transaction ends. */
  private async assertBranchAcceptsStaff(tx: Prisma.TransactionClient, clinicId: string, branchId: string) {
    const branch = await lockBranch(tx, clinicId, branchId, 'SHARE');
    if (!branch) throw new NotFoundException('Branch not found in this clinic.');
    if (!branch.isActive) throw new BadRequestException('Staff cannot be assigned to or activated in an inactive branch.');
  }

  private async branchForNewStaff(tx: Prisma.TransactionClient, clinicId: string, dto: CreateStaffDto, actor: AuthenticatedUser) {
    if (dto.role === StaffRole.ORGANIZATION_ADMIN) {
      if (dto.branchId) throw new BadRequestException('Organization Administrators are not assigned to a branch.');
      return null;
    }
    if (actor.role === StaffRole.BRANCH_ADMIN && dto.branchId && dto.branchId !== actor.branchId) {
      throw new NotFoundException('Branch not found in this clinic.');
    }
    const branchId = actor.role === StaffRole.BRANCH_ADMIN
      ? actor.branchId!
      : dto.branchId ?? (await ensurePrimaryBranch(tx, clinicId)).id;
    await this.assertBranchAcceptsStaff(tx, clinicId, branchId);
    return branchId;
  }

  getAssignableStaffRoles(clinicId: string, actor: AuthenticatedUser) {
    return assignableStaffRoles(clinicId, actor);
  }

  private recordStaffEvent(clinicId: string, actor: AuthenticatedUser, action: string,
    staffId: string, metadata: Record<string, unknown> = {}) {
    this.auditLog.recordEvent({
      clinicId, module: 'Staff', action, actorId: actor.id,
      actorName: actor.fullName, actorRole: actor.role,
      description: `Staff account ${action.toLowerCase().replace(/_/g, ' ')}.`,
      metadata: { staffId, ...metadata },
    });
  }

  /**
   * Locks the actor and any target, then returns the actor as currently stored.
   * The request's copy may predate a concurrent transfer, demotion or deactivation.
   */
  private async lockActor(tx: Prisma.TransactionClient, clinicId: string,
    actor: AuthenticatedUser, targetId?: string): Promise<AuthenticatedUser> {
    const rows = await lockStaff(tx, clinicId, targetId ? [actor.id, targetId] : [actor.id]);
    const current = rows.find(row => row.id === actor.id);
    if (!current?.isActive) throw new ForbiddenException('Your account can no longer manage staff.');
    return Object.assign({}, actor, { role: current.role, branchId: current.branchId });
  }

  async addStaff(clinicId: string, dto: CreateStaffDto, actor: AuthenticatedUser) {
    assertAssignableStaffRole(clinicId, actor, dto.role);
    assertNewPassword(dto.password);
    if (!dto.fullName?.trim() || typeof dto.password !== 'string' ||
      dto.password.length < 12 || Buffer.byteLength(dto.password, 'utf8') > 72) {
      throw new BadRequestException('A name and an initial password of at least 12 characters (maximum 72 UTF-8 bytes) are required.');
    }
    const existing = await this.prisma.user.findUnique({
      where: { email: dto.email.toLowerCase().trim() },
    });

    if (existing) {
      throw new ConflictException('A user with this email address already exists.');
    }

    const salt = await bcrypt.genSalt(12);
    const passwordHash = await bcrypt.hash(dto.password, salt);

    try {
      const staff = await this.prisma.$transaction(async tx => {
        const current = await this.lockActor(tx, clinicId, actor);
        assertAssignableStaffRole(clinicId, current, dto.role);
        return tx.user.create({
          data: {
            clinicId,
            branchId: await this.branchForNewStaff(tx, clinicId, dto, current),
            email: dto.email.toLowerCase().trim(),
            passwordHash,
            fullName: dto.fullName.trim(),
            phone: dto.phone?.trim() || null,
            role: dto.role,
            isPlatformAdmin: false,
            isPrimaryContact: false,
            isActive: true,
          },
          select: STAFF_SELECT,
        });
      });
      this.recordStaffEvent(clinicId, actor, 'STAFF_CREATED', staff.id, { role: staff.role, branchId: staff.branchId });
      return staff;
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') {
        throw new ConflictException('A user with this email address already exists.');
      }
      throw error;
    }
  }

  async updateStaff(clinicId: string, staffId: string, dto: UpdateStaffDto, actor: AuthenticatedUser) {
    assignableStaffRoles(clinicId, actor);
    if (dto.role !== undefined) assertAssignableStaffRole(clinicId, actor, dto.role);
    if (dto.fullName !== undefined && !dto.fullName.trim()) throw new BadRequestException('Full name is required.');
    const { updated, previous } = await this.prisma.$transaction(async tx => {
      const current = await this.lockActor(tx, clinicId, actor, staffId);
      if (dto.role !== undefined) assertAssignableStaffRole(clinicId, current, dto.role);
      const user = await tx.user.findFirst({ where: { id: staffId, clinicId, ...branchScope(current) } });
      if (!user) throw new NotFoundException('Staff member not found in this clinic.');
      assertManageableStaff(clinicId, current, user);
      if (current.role === StaffRole.BRANCH_ADMIN && dto.branchId !== undefined && dto.branchId !== user.branchId) {
        throw new ForbiddenException('Only Organization Administrators may move staff between branches.');
      }
      if (user.isPrimaryContact && (dto.isActive === false || (dto.role && dto.role !== user.role))) {
        throw new BadRequestException('The primary clinic owner cannot be deactivated or demoted.');
      }
      if (staffId === actor.id && (dto.isActive === false || (dto.role && dto.role !== user.role))) {
        throw new BadRequestException('You cannot deactivate or change the role of your own account.');
      }
      const role = dto.role ?? user.role;
      let branchId: string | null = user.branchId ?? null;
      if (role === StaffRole.ORGANIZATION_ADMIN) {
        if (dto.branchId !== undefined) throw new BadRequestException('Organization Administrators are not assigned to a branch.');
        branchId = null;
      } else if (dto.branchId !== undefined) {
        branchId = dto.branchId;
      } else if (user.role === StaffRole.ORGANIZATION_ADMIN) {
        branchId = (await ensurePrimaryBranch(tx, clinicId)).id;
      }
      const branchChanged = branchId !== (user.branchId ?? null);
      if (branchId && (branchChanged || (dto.isActive === true && !user.isActive))) {
        await this.assertBranchAcceptsStaff(tx, clinicId, branchId);
      }
      const updated = await tx.user.update({
        where: { id_clinicId: { id: staffId, clinicId } },
        data: {
          ...(branchChanged && { branchId }),
          ...(dto.fullName !== undefined && { fullName: dto.fullName.trim() }),
          ...(dto.phone !== undefined && { phone: dto.phone?.trim() || null }),
          ...(dto.role !== undefined && { role: dto.role }),
          ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        },
        select: STAFF_SELECT,
      });
      if (branchChanged || (dto.role !== undefined && dto.role !== user.role) ||
        (dto.isActive !== undefined && dto.isActive !== user.isActive)) {
        await tx.userSession.updateMany({
          where: { userId: staffId, clinicId, isRevoked: false },
          data: { isRevoked: true, revocationReason: 'Staff role, branch or account status changed by clinic administrator' },
        });
      }
      return { updated, previous: user };
    });
    if (updated.role !== previous.role) {
      this.recordStaffEvent(clinicId, actor, 'STAFF_ROLE_CHANGED', staffId, { previousRole: previous.role, role: updated.role });
    }
    if ((updated.branchId ?? null) !== (previous.branchId ?? null)) {
      this.recordStaffEvent(clinicId, actor, 'STAFF_BRANCH_CHANGED', staffId, { previousBranchId: previous.branchId ?? null, branchId: updated.branchId ?? null });
    }
    if (updated.isActive !== previous.isActive) {
      this.recordStaffEvent(clinicId, actor, updated.isActive ? 'STAFF_ACTIVATED' : 'STAFF_DEACTIVATED', staffId);
    }
    this.recordStaffEvent(clinicId, actor, 'STAFF_UPDATED', staffId);
    return updated;
  }

  async deleteStaff(clinicId: string, staffId: string, actor: AuthenticatedUser) {
    assignableStaffRoles(clinicId, actor);
    const removed = await this.prisma.$transaction(async tx => {
      const current = await this.lockActor(tx, clinicId, actor, staffId);
      const user = await tx.user.findFirst({ where: { id: staffId, clinicId, ...branchScope(current) } });
      if (!user) throw new NotFoundException('Staff member not found in this clinic.');
      assertManageableStaff(clinicId, current, user);
      if (user.isPrimaryContact || staffId === actor.id) {
        throw new BadRequestException('The primary owner and your own account cannot be removed.');
      }
      const updated = await tx.user.update({
        where: { id_clinicId: { id: staffId, clinicId } }, data: { isActive: false }, select: STAFF_SELECT,
      });
      await tx.userSession.updateMany({
        where: { userId: staffId, clinicId, isRevoked: false },
        data: { isRevoked: true, revocationReason: 'Staff access removed by clinic administrator' },
      });
      return updated;
    });
    this.recordStaffEvent(clinicId, actor, 'STAFF_REMOVED', staffId, { deletionMode: 'ACCESS_REVOKED_RECORDS_RETAINED' });
    return removed;
  }

  // ------------------------------------------
  // Clinical Configuration Persistence
  // ------------------------------------------

  async getClinicalConfig(clinicId: string) {
    const clinic = await this.prisma.clinic.findUnique({ where: { id: clinicId }, select: { clinicalConfig: true } });
    if (!clinic) throw new NotFoundException('Clinic not found.');
    const stored = (clinic.clinicalConfig || {}) as Record<string, any>;
    const tariffs = await this.prisma.serviceTariff.findMany({ where: { clinicId, isActive: true }, orderBy: { name: 'asc' } });
    const procedures = new Map((stored.customProcedures || []).map((p: any) => [p.name, p]));
    for (const t of tariffs) procedures.set(t.name, { id: t.id, name: t.name, code: t.code || '', category: t.category, fee: String(t.standardFee), estMinutes: (stored.customProcedures || []).find((p: any) => p.name === t.name)?.estMinutes || 30, isCustom: true });
    if (Object.keys(stored).length || tariffs.length) return { ...stored, customProcedures: [...procedures.values()] };

    return {
      customMedicines: [],
      customProcedures: [],
      customDiagnoses: [],
      customTemplates: [],
      governancePolicies: {
        mandatoryConsentForSurgery: true,
        mandatoryDiagnosisBeforeRx: true,
        twoFactorForPrescriptions: false,
        autoRecallIntervalMonths: 6,
      },
    };
  }

  async updateClinicalConfig(clinicId: string, config: ClinicalConfigDto) {
    for (const entry of [...(config.customMedicines || []), ...(config.customProcedures || []), ...(config.customDiagnoses || [])]) {
      if (!entry.name?.trim()) throw new BadRequestException('Catalogue entries require a name.');
    }
    for (const entry of config.customTemplates || []) if (!entry.title?.trim()) throw new BadRequestException('Templates require a title.');
    await this.prisma.$transaction(async tx => {
      const existing = await tx.clinic.findUnique({ where: { id: clinicId }, select: { clinicalConfig: true } });
      if (!existing) throw new NotFoundException('Clinic not found.');
      const merged = { ...(existing.clinicalConfig as object), ...JSON.parse(JSON.stringify(config)) };
      await tx.clinic.update({ where: { id: clinicId }, data: { clinicalConfig: merged as any } });
      if (config.customProcedures !== undefined) {
        const previous = (existing.clinicalConfig as any)?.customProcedures || [];
        const retained = new Set(config.customProcedures.map(p => p.name?.trim()));
        const removed = previous.map((p: any) => p.name?.trim()).filter((name: string) => name && !retained.has(name));
        if (removed.length) await tx.serviceTariff.updateMany({ where: { clinicId, name: { in: removed } }, data: { isActive: false } });
      }
      for (const procedure of config.customProcedures || []) {
        const fee = Number(String(procedure.fee ?? procedure.price ?? '').replace(/[₹,\s]/g, ''));
        if (!Number.isFinite(fee) || fee < 0 || fee > 99999999) throw new BadRequestException('Procedure fee must be a valid non-negative amount.');
        await tx.serviceTariff.upsert({ where: { clinicId_name: { clinicId, name: procedure.name!.trim() } },
          create: { clinicId, name: procedure.name!.trim(), code: procedure.code, category: procedure.category || 'General', standardFee: fee },
          update: { code: procedure.code, category: procedure.category || 'General', standardFee: fee, isActive: true } });
      }
    });
    return { success: true, updatedConfig: config };
  }

  // ------------------------------------------
  // Security Audit Logging
  // ------------------------------------------

  recordSecurityAudit(
    clinicId: string,
    action: string,
    actorName: string,
    actorRole: string,
    description: string,
    severity: 'info' | 'warn' | 'success' = 'info',
  ) {
    this.auditLog.recordEvent({ clinicId, module: 'Security', action, actorName, actorRole, description, severity });
    try {
      this.ensureStorageDirectories();
      const file = this.getSecurityAuditFilePath(clinicId);
      let logs: SecurityAuditEvent[] = [];
      if (fs.existsSync(file)) {
        logs = JSON.parse(fs.readFileSync(file, 'utf-8'));
      }
      logs.unshift({
        id: `sec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        timestamp: new Date().toISOString(),
        module: 'Security',
        action,
        actorName,
        actorRole,
        description,
        severity,
      });
      // Keep max 100 security logs per clinic
      fs.writeFileSync(file, JSON.stringify(logs.slice(0, 100), null, 2), 'utf-8');
    } catch {}
  }

  // ------------------------------------------
  // Activity Log Aggregation
  // ------------------------------------------

  async getActivityLog(clinicId: string, limit: number = 50) {
    const maxItems = Math.min(Math.max(limit, 10), 200);

    const safeFetch = async <T>(fetcher: () => Promise<T[]> | undefined): Promise<T[]> => {
      try {
        const promise = fetcher();
        if (!promise || typeof (promise as any).then !== 'function') return [];
        const res = await promise;
        return Array.isArray(res) ? res : [];
      } catch {
        return [];
      }
    };

    const [
      inventoryAudits,
      treatmentHistories,
      clinicalAddenda,
      payments,
      consents,
      recentUsers,
      recentPatients,
      recentAppointments,
      recentPrescriptions,
    ] = await Promise.all([
      safeFetch(() =>
        this.prisma.inventoryAudit?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.treatmentPlanHistory?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.clinicalNoteAddendum?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.invoicePayment?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.patientConsent?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.user?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.patient?.findMany({
          where: { clinicId },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.appointment?.findMany({
          where: { clinicId },
          include: { patient: { select: { firstName: true, lastName: true } } },
          take: maxItems,
          orderBy: { updatedAt: 'desc' },
        }),
      ),
      safeFetch(() =>
        this.prisma.prescription?.findMany({
          where: { clinicId },
          include: { patient: { select: { firstName: true, lastName: true } } },
          take: maxItems,
          orderBy: { createdAt: 'desc' },
        }),
      ),
    ]);

    const events: Array<{
      id: string;
      timestamp: string;
      module: 'Patients' | 'Clinical' | 'Billing' | 'Inventory' | 'Staff' | 'Security' | 'Appointments';
      action: string;
      actorName: string;
      actorRole?: string;
      description: string;
      severity: 'info' | 'warn' | 'success';
    }> = [];

    // 1. Inventory Audits
    for (const a of inventoryAudits) {
      events.push({
        id: `inv-${a.id}`,
        timestamp: a.createdAt.toISOString(),
        module: 'Inventory',
        action: 'STOCK_CONSUMED',
        actorName: a.confirmedBy || a.doctorName || 'Inventory Staff',
        actorRole: 'STAFF',
        description: `Material consumption recorded for ${a.procedureName} (Patient: ${a.patientName})`,
        severity: 'info',
      });
    }

    // 2. Treatment Plan Histories
    for (const th of treatmentHistories) {
      const detailsStr = th.details ? (typeof th.details === 'string' ? th.details : JSON.stringify(th.details)) : '';
      events.push({
        id: `tp-${th.id}`,
        timestamp: th.createdAt.toISOString(),
        module: 'Clinical',
        action: th.action,
        actorName: th.userName || 'Clinical Practitioner',
        actorRole: th.userRole || 'DOCTOR',
        description: detailsStr ? `Treatment Plan: ${th.action} (${detailsStr.slice(0, 80)})` : `Treatment Plan action: ${th.action}`,
        severity: th.action.includes('REJECT') ? 'warn' : 'success',
      });
    }

    // 3. Clinical Note Addenda
    for (const ca of clinicalAddenda) {
      events.push({
        id: `cna-${ca.id}`,
        timestamp: ca.createdAt.toISOString(),
        module: 'Clinical',
        action: 'ADDENDUM_ADDED',
        actorName: ca.authorName || 'Practitioner',
        actorRole: 'DOCTOR',
        description: `Addendum attached: ${ca.content?.slice(0, 80)}`,
        severity: 'info',
      });
    }

    // 4. Billing Payments
    for (const p of payments) {
      events.push({
        id: `pay-${p.id}`,
        timestamp: p.createdAt.toISOString(),
        module: 'Billing',
        action: p.type,
        actorName: 'Billing Staff',
        actorRole: 'RECEPTIONIST',
        description: `${p.type} of ₹${Number(p.amount).toLocaleString('en-IN')} via ${p.mode}${p.reference ? ` (Ref: ${p.reference})` : ''}`,
        severity: 'success',
      });
    }

    // 5. Patient Consents
    for (const c of consents) {
      events.push({
        id: `cns-${c.id}`,
        timestamp: c.createdAt.toISOString(),
        module: 'Patients',
        action: `CONSENT_${c.status.toUpperCase()}`,
        actorName: 'Clinical Practitioner',
        actorRole: 'DOCTOR',
        description: `${c.consentType} status updated to ${c.status}`,
        severity: c.status === 'Revoked' ? 'warn' : 'info',
      });
    }

    // 6. Staff Onboarded
    for (const u of recentUsers) {
      events.push({
        id: `usr-${u.id}`,
        timestamp: u.createdAt.toISOString(),
        module: 'Staff',
        action: 'STAFF_ONBOARDED',
        actorName: 'Clinic Administrator',
        actorRole: 'ORGANIZATION_ADMIN',
        description: `Staff member ${u.fullName} (${u.role}) active in clinic`,
        severity: 'info',
      });
    }

    // 7. Patient Registrations
    for (const pt of recentPatients) {
      events.push({
        id: `pt-${pt.id}`,
        timestamp: pt.createdAt.toISOString(),
        module: 'Patients',
        action: 'PATIENT_REGISTERED',
        actorName: 'Front Desk',
        actorRole: 'RECEPTIONIST',
        description: `New patient registered: ${pt.firstName} ${pt.lastName} (${pt.patientCode})`,
        severity: 'success',
      });
    }

    // 8. Appointments (Scheduled & Cancelled)
    for (const app of recentAppointments) {
      const patientName = app.patient ? `${app.patient.firstName} ${app.patient.lastName}` : 'Patient';
      if (app.status === 'CANCELLED') {
        events.push({
          id: `app-cnl-${app.id}`,
          timestamp: app.updatedAt.toISOString(),
          module: 'Appointments',
          action: 'APPOINTMENT_CANCELLED',
          actorName: 'Front Desk',
          actorRole: 'RECEPTIONIST',
          description: `Appointment for ${patientName} cancelled${app.cancellationReason ? `: ${app.cancellationReason}` : ''}`,
          severity: 'warn',
        });
      } else {
        events.push({
          id: `app-sch-${app.id}`,
          timestamp: app.createdAt.toISOString(),
          module: 'Appointments',
          action: 'APPOINTMENT_SCHEDULED',
          actorName: 'Front Desk',
          actorRole: 'RECEPTIONIST',
          description: `Appointment scheduled for ${patientName} (${app.treatmentType || 'Consultation'})`,
          severity: 'info',
        });
      }
    }

    // 9. Prescriptions
    for (const rx of recentPrescriptions) {
      const patientName = rx.patient ? `${rx.patient.firstName} ${rx.patient.lastName}` : 'Patient';
      events.push({
        id: `rx-${rx.id}`,
        timestamp: rx.createdAt.toISOString(),
        module: 'Clinical',
        action: 'PRESCRIPTION_ISSUED',
        actorName: 'Treating Dentist',
        actorRole: 'DOCTOR',
        description: `Prescription #${rx.prescriptionNumber} generated for ${patientName}`,
        severity: 'info',
      });
    }

    const persisted = await safeFetch(() => this.prisma.auditEvent?.findMany({ where: { clinicId }, orderBy: { createdAt: 'desc' }, take: maxItems }));
    for (const event of persisted as any[]) events.push({ ...event, timestamp: event.createdAt.toISOString() });

    // 10. Security Audit Events
    try {
      const secFile = this.getSecurityAuditFilePath(clinicId);
      if (fs.existsSync(secFile)) {
        const secEvents: SecurityAuditEvent[] = JSON.parse(fs.readFileSync(secFile, 'utf-8'));
        events.push(...secEvents);
      }
    } catch {}

    events.sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime());

    return events.slice(0, maxItems);
  }
}
