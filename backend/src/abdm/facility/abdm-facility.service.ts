import { ConflictException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../../common/decorators/current-user.decorator.js';
import { AuditLogService } from '../../common/services/audit-log.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';
import type { UpdateAbdmFacilityDto } from './update-abdm-facility.dto.js';

export interface AbdmFacilitySettings {
  configured: boolean;
  hfrFacilityId: string | null;
  hipId: string | null;
  bridgeId: string | null;
  registeredAt: Date | null;
}

const EMPTY: AbdmFacilitySettings = {
  configured: false,
  hfrFacilityId: null,
  hipId: null,
  bridgeId: null,
  registeredAt: null,
};

/**
 * A clinic's ABDM identifiers (HFR facility ID, HIP ID, bridge ID).
 * Every query is scoped to the caller's clinicId. Saving settings does not
 * require ABDM_ENABLED, so a clinic can prepare its IDs before go-live.
 */
@Injectable()
export class AbdmFacilityService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
  ) {}

  async get(clinicId: string): Promise<AbdmFacilitySettings> {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    const row = await this.prisma.abdmFacility.findUnique({ where: { clinicId } });
    if (!row) return EMPTY;
    return {
      configured: true,
      hfrFacilityId: row.hfrFacilityId,
      hipId: row.hipId,
      bridgeId: row.bridgeId,
      registeredAt: row.registeredAt,
    };
  }

  async save(
    clinicId: string,
    dto: UpdateAbdmFacilityDto,
    actor: AuthenticatedUser,
  ): Promise<AbdmFacilitySettings> {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    const bridgeId = dto.bridgeId ?? null;

    const { saved, changed } = await this.prisma.$transaction(async (tx) => {
      // A HIP ID routes ABDM callbacks to one clinic, so it must be unique.
      // (Application-level check; there is no database constraint yet.)
      const taken = await tx.abdmFacility.findFirst({
        where: { hipId: { equals: dto.hipId, mode: 'insensitive' }, clinicId: { not: clinicId } },
        select: { id: true },
      });
      if (taken) throw new ConflictException('This HIP ID is already in use.');

      const existing = await tx.abdmFacility.findUnique({ where: { clinicId } });
      const changed = [
        existing?.hfrFacilityId !== dto.hfrFacilityId && 'hfrFacilityId',
        existing?.hipId !== dto.hipId && 'hipId',
        (existing?.bridgeId ?? null) !== bridgeId && 'bridgeId',
      ].filter(Boolean) as string[];

      const saved = await tx.abdmFacility.upsert({
        where: { clinicId },
        create: { clinicId, hfrFacilityId: dto.hfrFacilityId, hipId: dto.hipId, bridgeId },
        // Changed identifiers are no longer the ones registered with ABDM.
        update: {
          hfrFacilityId: dto.hfrFacilityId,
          hipId: dto.hipId,
          bridgeId,
          ...(existing && changed.length > 0 && { registeredAt: null }),
        },
      });
      return { saved, changed };
    });

    if (changed.length > 0) {
      this.audit.recordEvent({
        clinicId,
        module: 'Settings',
        action: 'ABDM_FACILITY_UPDATED',
        actorId: actor.id,
        actorName: actor.fullName,
        actorRole: actor.role,
        description: 'ABDM facility identifiers were updated.',
        metadata: { changedFields: changed },
      });
    }
    return {
      configured: true,
      hfrFacilityId: saved.hfrFacilityId,
      hipId: saved.hipId,
      bridgeId: saved.bridgeId,
      registeredAt: saved.registeredAt,
    };
  }
}
