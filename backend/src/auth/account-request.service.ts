import { securityPost } from '../common/security-http.js';
import { Inject, Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimiterService } from '../common/services/rate-limiter.service.js';
import { MfaService } from './mfa.service.js';
import { ensurePrimaryBranch } from '../clinics/branch.util.js';

export const ACCOUNT_REQUEST_MESSAGE = 'Request received. Try signing in shortly, or use password recovery if you need help accessing your account.';
export const RESET_REQUEST_MESSAGE = 'If this address has an active account, a password recovery link will be sent.';

/** Public requests enqueue identical work regardless of account existence. No email lookup or delivery happens in the HTTP response. */
@Injectable()
export class AccountRequestService implements OnModuleInit, OnModuleDestroy {
  private timer?: ReturnType<typeof setInterval>;
  private running?: Promise<void>;
  private readonly logger = new Logger(AccountRequestService.name);
  constructor(@Inject(PrismaService) private readonly db: PrismaService,
    @Inject(MfaService) private readonly encryption: MfaService,
    @Inject(RateLimiterService) private readonly limits: RateLimiterService) {}

  onModuleInit() {
    this.timer = setInterval(() => {
      if (!this.running) this.running = this.drain().catch(() => {
        this.logger.error('Account request processing failed; pending requests will be retried.');
      }).finally(() => { this.running = undefined; });
    }, 1000);
    this.timer.unref();
  }
  async onModuleDestroy() { clearInterval(this.timer); await this.running; }

  async enqueue(kind: 'REGISTER' | 'RESET', email: string, payload: Record<string, unknown> = {}) {
    const normalized = email.trim().toLowerCase();
    const digest = createHash('sha256').update(normalized).digest('hex');
    const minute = await this.limits.consume(`account-request:${kind}:${digest}:minute`, 1, 60);
    const hour = await this.limits.consume(`account-request:${kind}:${digest}:hour`, 5, 3600);
    if (minute.allowed && hour.allowed) {
      const encryptedPayload = this.encryption.encrypt(Buffer.from(JSON.stringify({ ...payload, email: normalized })));
      await this.db.accountRequest.create({ data: { kind, encryptedPayload } });
    }
    return { success: true, message: kind === 'REGISTER' ? ACCOUNT_REQUEST_MESSAGE : RESET_REQUEST_MESSAGE };
  }

  async drain() {
    // A lease survives process crashes; SKIP LOCKED prevents duplicate claims across replicas.
    const rows = await this.db.$queryRaw<Array<{ id: string; kind: string; encryptedPayload: string; attempts: number }>>`
      UPDATE "AccountRequest" SET "availableAt" = NOW() + INTERVAL '60 seconds', attempts = attempts + 1
      WHERE id IN (SELECT id FROM "AccountRequest" WHERE "availableAt" <= NOW()
        AND "createdAt" > NOW() - INTERVAL '1 day' AND attempts < 3
        ORDER BY "createdAt" LIMIT 1 FOR UPDATE SKIP LOCKED)
      RETURNING id, kind, "encryptedPayload", attempts`;
    for (const row of rows) {
      try {
        const payload = JSON.parse(this.encryption.decryptPayload(row.encryptedPayload).toString('utf8'));
        if (row.kind === 'REGISTER') await this.register(payload);
        else if (row.kind === 'RESET') await this.deliverReset(payload.email, row.id);
        await this.db.accountRequest.delete({ where: { id: row.id } });
      } catch {
        this.logger.error('Account request failed; retry lease retained.');
      }
    }
    await this.db.accountRequest.deleteMany({ where: { OR: [{ createdAt: { lt: new Date(Date.now() - 86400000) } }, { attempts: { gte: 3 }, availableAt: { lte: new Date() } }] } });
  }

  private async register(dto: any) {
    await this.db.$transaction(async tx => {
      if (await tx.user.findUnique({ where: { email: dto.email }, select: { id: true } })) return;
      const clinic = await tx.clinic.create({ data: {
        name: dto.clinicName.trim(), slug: `clinic-${randomUUID()}`, phone: dto.mobile, email: dto.email,
        city: dto.city || null, state: dto.state || null, country: dto.country || 'India',
        address: dto.address || null, practiceType: dto.practiceType || 'Solo',
      } });
      await ensurePrimaryBranch(tx, clinic.id);
      await tx.user.create({ data: { clinicId: clinic.id, email: dto.email, passwordHash: dto.passwordHash,
        fullName: dto.fullName.trim(), phone: dto.mobile, role: 'ORGANIZATION_ADMIN',
        isPlatformAdmin: false, isPrimaryContact: true, isActive: true } });
    });
  }

  private async deliverReset(email: string, jobId: string) {
    const user = await this.db.user.findUnique({ where: { email }, select: { id: true, isActive: true } });
    if (!user?.isActive) return;
    const { randomBytes } = await import('node:crypto');
    const token = randomBytes(32).toString('hex');
    const row = await this.db.passwordReset.create({ data: { userId: user.id,
      tokenHash: createHash('sha256').update(token).digest('hex'), expiresAt: new Date(Date.now() + 1800000) } });
    try {
      const link = new URL('/reset-password', process.env.PUBLIC_APP_URL);
      link.hash = new URLSearchParams({ token }).toString();
      const response = await securityPost(process.env.PASSWORD_RESET_DELIVERY_URL!, { method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${process.env.PASSWORD_RESET_DELIVERY_KEY}`, 'Idempotency-Key': `${jobId}:${row.id}` },
        body: JSON.stringify({ to: email, template: 'password-reset', resetUrl: link.href, expiresInMinutes: 30 }), signal: AbortSignal.timeout(10000) });
      if (!response.ok) throw new Error('Delivery rejected');
    } catch {
      await this.db.passwordReset.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
      throw new Error('Delivery unavailable');
    }
  }
}
