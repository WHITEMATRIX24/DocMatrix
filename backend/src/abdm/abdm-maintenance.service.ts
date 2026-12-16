import { Inject, Injectable, Logger, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { ABDM_CONFIG, type AbdmConfig } from './abdm.config.js';
import { AbdmConsentService } from './consent/abdm-consent.service.js';

/** Gateway request rows are kept this many days. Never lower than the floor. */
export const GATEWAY_LOG_RETENTION_DAYS = 30;
/**
 * Inbound rows are the replay-protection record, so they must outlive any
 * callback token. 7 days is a deliberately generous floor, not a confirmed
 * gateway value (see SANDBOX_CONFIRMATION_LIST.md, G2/G4).
 */
export const GATEWAY_LOG_MIN_DAYS = 7;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/**
 * Housekeeping for ABDM data: marks due consents as expired and deletes old
 * gateway request rows. Runs only when ABDM_ENABLED is true.
 */
@Injectable()
export class AbdmMaintenanceService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AbdmMaintenanceService.name);
  private timer?: ReturnType<typeof setInterval>;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly consents: AbdmConsentService,
    @Inject(ABDM_CONFIG) private readonly config: AbdmConfig,
  ) {}

  onModuleInit() {
    if (!this.config.enabled) return;
    this.timer = setInterval(() => void this.runOnce(), HOUR);
    this.timer.unref();
  }

  onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
  }

  /** One pass. Overlapping passes are skipped. Never throws. */
  async runOnce(now = new Date()): Promise<{ expired: number; pruned: number } | null> {
    if (this.running) return null;
    this.running = true;
    try {
      const expired = await this.expireDueConsents(now);
      const pruned = await this.pruneGatewayRequests(now);
      return { expired, pruned };
    } catch (error) {
      // Log the error type only: messages from the database can carry row data.
      this.logger.error(`ABDM maintenance failed (${(error as Error)?.name ?? 'Error'}).`);
      return null;
    } finally {
      this.running = false;
    }
  }

  /** Expires due consents clinic by clinic so each expiry is audited for its own clinic. */
  async expireDueConsents(now = new Date()): Promise<number> {
    const due = await this.prisma.abdmConsentArtefact.findMany({
      where: { status: 'GRANTED', expiry: { lte: now } },
      select: { clinicId: true },
      distinct: ['clinicId'],
    });
    let total = 0;
    for (const { clinicId } of due) total += await this.consents.expireDue(clinicId, now);
    return total;
  }

  async pruneGatewayRequests(now = new Date(), days = GATEWAY_LOG_RETENTION_DAYS): Promise<number> {
    const keepDays = Math.max(GATEWAY_LOG_MIN_DAYS, Number.isFinite(days) ? days : GATEWAY_LOG_RETENTION_DAYS);
    const { count } = await this.prisma.abdmGatewayRequest.deleteMany({
      where: { createdAt: { lt: new Date(now.getTime() - keepDays * DAY) } },
    });
    return count;
  }
}
