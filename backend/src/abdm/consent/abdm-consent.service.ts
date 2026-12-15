import { BadRequestException, ForbiddenException, Inject, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditLogService } from '../../common/services/audit-log.service.js';
import { PrismaService } from '../../prisma/prisma.service.js';

/**
 * A consent artefact in our own normalised shape. Mapping the gateway's callback
 * body onto this is a separate step (payload shape unconfirmed, TASKS P1-2), so
 * this service never parses raw gateway JSON.
 */
export interface ConsentArtefactInput {
  consentId: string;
  consentDetail: Prisma.InputJsonValue;
  hiTypes: string[];
  dateRangeFrom: Date;
  dateRangeTo: Date;
  expiry: Date;
}

export interface ConsentScope {
  hiType: string;
  /** Records dated from..to must lie inside the consented date range. */
  from: Date;
  to: Date;
}

const DENIED = 'Consent does not permit this data sharing.';

/**
 * Stores and enforces consent artefacts. Every query is scoped by clinicId.
 * Enforcement deliberately re-checks expiry at call time, so a missed sweep can
 * never allow sharing after the consent has expired.
 */
@Injectable()
export class AbdmConsentService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditLogService) private readonly audit: AuditLogService,
  ) {}

  /** Idempotent: a repeated notify never re-grants a revoked or expired consent. */
  async record(clinicId: string, input: ConsentArtefactInput, now = new Date()) {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    if (!input.consentId?.trim()) throw new BadRequestException('consentId is required.');
    if (!input.hiTypes?.length || input.hiTypes.some((t) => !t?.trim())) {
      throw new BadRequestException('At least one HI type is required.');
    }
    const dates = [input.dateRangeFrom, input.dateRangeTo, input.expiry];
    if (dates.some((d) => !(d instanceof Date) || Number.isNaN(d.getTime()))) {
      throw new BadRequestException('Consent dates are invalid.');
    }
    if (input.dateRangeFrom > input.dateRangeTo) throw new BadRequestException('Consent date range is inverted.');
    if (input.expiry <= now) throw new BadRequestException('Consent has already expired.');

    const existing = await this.prisma.abdmConsentArtefact.findUnique({ where: { consentId: input.consentId } });
    if (existing) {
      // consentId is globally unique; never let one clinic touch another's artefact.
      if (existing.clinicId !== clinicId) throw new ForbiddenException(DENIED);
      return existing;
    }
    const created = await this.prisma.abdmConsentArtefact.create({
      data: {
        clinicId,
        consentId: input.consentId,
        consentDetail: input.consentDetail,
        hiTypes: input.hiTypes,
        dateRangeFrom: input.dateRangeFrom,
        dateRangeTo: input.dateRangeTo,
        expiry: input.expiry,
        status: 'GRANTED',
      },
    });
    this.log(clinicId, 'ABDM_CONSENT_RECEIVED', created.id);
    return created;
  }

  async revoke(clinicId: string, consentId: string) {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    const { count } = await this.prisma.abdmConsentArtefact.updateMany({
      where: { clinicId, consentId, status: 'GRANTED' },
      data: { status: 'REVOKED' },
    });
    if (count > 0) this.log(clinicId, 'ABDM_CONSENT_REVOKED', consentId);
    return count > 0;
  }

  /** Marks due consents EXPIRED. Safe to run on a schedule; returns how many changed. */
  async expireDue(clinicId: string, now = new Date()): Promise<number> {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    const { count } = await this.prisma.abdmConsentArtefact.updateMany({
      where: { clinicId, status: 'GRANTED', expiry: { lte: now } },
      data: { status: 'EXPIRED' },
    });
    return count;
  }

  /** Throws unless the consent is granted, unexpired and covers the HI type and range. */
  async assertCovers(clinicId: string, consentId: string, scope: ConsentScope, now = new Date()): Promise<void> {
    if (!clinicId) throw new ForbiddenException('A clinic is required.');
    const row = await this.prisma.abdmConsentArtefact.findFirst({ where: { clinicId, consentId } });
    const ok =
      !!row &&
      row.status === 'GRANTED' &&
      row.expiry > now &&
      row.hiTypes.includes(scope.hiType) &&
      scope.from <= scope.to &&
      scope.from >= row.dateRangeFrom &&
      scope.to <= row.dateRangeTo;
    // One generic message: do not reveal whether the artefact exists or why it failed.
    if (!ok) throw new ForbiddenException(DENIED);
  }

  private log(clinicId: string, action: string, reference: string) {
    this.audit.recordEvent({
      clinicId,
      module: 'Clinical',
      action,
      description: action === 'ABDM_CONSENT_RECEIVED' ? 'An ABDM consent artefact was received.' : 'An ABDM consent artefact was revoked.',
      metadata: { reference },
    });
  }
}
