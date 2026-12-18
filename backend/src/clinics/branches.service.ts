import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { StaffRole } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service.js';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { AuthenticatedUser } from '../common/decorators/current-user.decorator.js';
import { ensurePrimaryBranch, lockBranch } from './branch.util.js';
import { CreateBranchDto } from './dto/create-branch.dto.js';
import { UpdateBranchDto } from './dto/update-branch.dto.js';

const BRANCH_SELECT = {
  id: true, name: true, address: true, city: true, state: true, postalCode: true,
  phone: true, isPrimary: true, isActive: true,
  _count: { select: { users: { where: { isActive: true } } } },
} as const;

type BranchRow = Prisma.BranchGetPayload<{ select: typeof BRANCH_SELECT }>;
const toResponse = ({ _count, ...branch }: BranchRow) => ({ ...branch, activeStaffCount: _count.users });
const optionalText = ['address', 'city', 'state', 'postalCode', 'phone'] as const;

@Injectable()
export class BranchesService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditLogService) private readonly auditLog: AuditLogService,
  ) {}

  /** Organization Admins see every branch; Branch Admins only their own. */
  async list(clinicId: string, actor: AuthenticatedUser) {
    this.assertMember(clinicId, actor);
    const isOwner = actor.role === StaffRole.ORGANIZATION_ADMIN;
    if (!isOwner && (actor.role !== StaffRole.BRANCH_ADMIN || !actor.branchId)) return [];
    if (isOwner) await this.prisma.$transaction(tx => ensurePrimaryBranch(tx, clinicId));
    const branches = await this.prisma.branch.findMany({
      where: { clinicId, ...(!isOwner && { id: actor.branchId! }) },
      select: BRANCH_SELECT,
      orderBy: [{ isPrimary: 'desc' }, { name: 'asc' }],
    });
    return branches.map(toResponse);
  }

  async create(clinicId: string, dto: CreateBranchDto, actor: AuthenticatedUser) {
    this.assertOwner(clinicId, actor);
    const name = dto.name.trim();
    const branch = await this.withUniqueName(() => this.prisma.$transaction(async tx => {
      await ensurePrimaryBranch(tx, clinicId);
      await this.assertNameAvailable(tx, clinicId, name);
      return tx.branch.create({
        data: { clinicId, name, ...Object.fromEntries(optionalText.map(key => [key, dto[key]?.trim() || null])) },
        select: BRANCH_SELECT,
      });
    }));
    this.record(clinicId, actor, 'BRANCH_CREATED', branch.id);
    return toResponse(branch);
  }

  async update(clinicId: string, branchId: string, dto: UpdateBranchDto, actor: AuthenticatedUser) {
    this.assertOwner(clinicId, actor);
    const name = dto.name?.trim();
    const { branch, wasActive } = await this.withUniqueName(() => this.prisma.$transaction(async tx => {
      const current = await lockBranch(tx, clinicId, branchId, 'UPDATE');
      if (!current) throw new NotFoundException('Branch not found in this clinic.');
      if (dto.isActive === false && current.isActive) {
        if (current.isPrimary) throw new BadRequestException('The primary branch cannot be deactivated.');
        const activeStaff = await tx.user.count({ where: { clinicId, branchId, isActive: true } });
        if (activeStaff > 0) {
          throw new ConflictException('Move or deactivate the active staff of this branch before deactivating it.');
        }
      }
      if (name !== undefined) await this.assertNameAvailable(tx, clinicId, name, branchId);
      const data: Prisma.BranchUpdateInput = {
        ...(name !== undefined && { name }),
        ...(dto.isActive !== undefined && { isActive: dto.isActive }),
        ...Object.fromEntries(optionalText.filter(key => dto[key] !== undefined).map(key => [key, dto[key]!.trim() || null])),
      };
      return {
        branch: await tx.branch.update({ where: { id_clinicId: { id: branchId, clinicId } }, data, select: BRANCH_SELECT }),
        wasActive: current.isActive,
      };
    }));
    const action = branch.isActive === wasActive ? 'BRANCH_UPDATED' : branch.isActive ? 'BRANCH_ACTIVATED' : 'BRANCH_DEACTIVATED';
    this.record(clinicId, actor, action, branchId);
    return toResponse(branch);
  }

  private assertMember(clinicId: string, actor: AuthenticatedUser) {
    if (!clinicId || actor?.clinicId !== clinicId) throw new ForbiddenException('A clinic is required.');
  }

  private assertOwner(clinicId: string, actor: AuthenticatedUser) {
    this.assertMember(clinicId, actor);
    if (actor.role !== StaffRole.ORGANIZATION_ADMIN) {
      throw new ForbiddenException('Only Organization Administrators may manage branches.');
    }
  }

  private async assertNameAvailable(tx: Prisma.TransactionClient, clinicId: string, name: string, exceptId?: string) {
    const clash = await tx.branch.findFirst({
      where: { clinicId, name: { equals: name, mode: 'insensitive' }, ...(exceptId && { id: { not: exceptId } }) },
      select: { id: true },
    });
    if (clash) throw new ConflictException('A branch with this name already exists.');
  }

  private async withUniqueName<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if ((error as { code?: string })?.code === 'P2002') throw new ConflictException('A branch with this name already exists.');
      throw error;
    }
  }

  private record(clinicId: string, actor: AuthenticatedUser, action: string, branchId: string) {
    this.auditLog.recordEvent({
      clinicId, module: 'Staff', action, actorId: actor.id, actorName: actor.fullName, actorRole: actor.role,
      description: `${action.toLowerCase().replace(/_/g, ' ')}.`, metadata: { branchId },
    });
  }
}
