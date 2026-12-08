import { assertNewPassword } from './password.policy.js';
import { Injectable, Inject, Logger, Optional, BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
import { AccountRequestService } from './account-request.service.js';
import { AlertingService } from '../common/services/alerting.service.js';
import { sanitizeEndpointForDisplay, sanitizeSecretString } from '../common/security/log-sanitizer.js';

@Injectable()
export class PasswordRecoveryService {
  private readonly logger = new Logger(PasswordRecoveryService.name);

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Optional() @Inject(AccountRequestService) private readonly requests?: AccountRequestService,
    @Optional() @Inject(AlertingService) private readonly alerting?: AlertingService,
  ) {}

  async request(email: string) {
    const endpoint = process.env.PASSWORD_RESET_DELIVERY_URL;
    const key = process.env.PASSWORD_RESET_DELIVERY_KEY;
    const appUrl = process.env.PUBLIC_APP_URL;
    if (!endpoint || !key || !appUrl) throw new ServiceUnavailableException('Password recovery is not configured. Contact your clinic administrator.');
    let delivery: URL, origin: URL;
    try { delivery = new URL(endpoint); origin = new URL(appUrl); } catch { throw new ServiceUnavailableException('Password recovery configuration is invalid.'); }
    if (delivery.username || delivery.password || origin.username || origin.password) {
      throw new ServiceUnavailableException('Password recovery URL configuration cannot contain embedded credentials.');
    }
    if (process.env.NODE_ENV === 'production' && (delivery.protocol !== 'https:' || origin.protocol !== 'https:')) throw new ServiceUnavailableException('Secure password recovery delivery is required.');
    if (this.requests && typeof (this.requests as any).enqueue === 'function') {
      return this.requests.enqueue('RESET', email);
    }
    const message = 'If this address has an active account, a password recovery link will be sent.';
    const user = await this.db.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    if (!user?.isActive) return { success: true, message };
    const token = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const row = await this.db.passwordReset.create({ data: { userId: user.id, tokenHash, expiresAt: new Date(Date.now() + 30 * 60000) } });
    const link = new URL('/reset-password', origin); link.hash = new URLSearchParams({ token }).toString();
    try {
      const response = await this.deliverWithRetry(delivery, key, tokenHash, {
        to: user.email,
        template: 'password-reset',
        resetUrl: link.href,
        expiresInMinutes: 30,
      });
      if (!response.ok) throw new Error(`Delivery rejected (HTTP ${response.status || 'unknown'})`);
    } catch (err: any) {
      await this.db.passwordReset.update({ where: { id: row.id }, data: { consumedAt: new Date() } });
      // Keep the public response identical for unknown accounts and delivery failures.
      const reason = sanitizeSecretString(err?.message || 'Password recovery delivery failed');
      this.logger.error(`Password recovery delivery failed; token invalidated (${sanitizeEndpointForDisplay(endpoint)}): ${reason}`);
      this.alerting?.emit({
        rule: 'EMAIL_DELIVERY_FAILED',
        severity: 'warning',
        title: 'Password reset email delivery failed',
        summary: `Failed delivering password recovery payload to ${sanitizeEndpointForDisplay(endpoint)}: ${reason}`,
        fingerprint: 'email_delivery:password_reset',
        metadata: { template: 'password-reset', endpoint: sanitizeEndpointForDisplay(endpoint) },
      });
    }
    return { success: true, message };
  }

  private async deliverWithRetry(
    delivery: URL,
    key: string,
    idempotencyKey: string,
    payload: Record<string, unknown>,
  ): Promise<Response> {
    const response = await fetch(delivery, {
      method: 'POST',
      redirect: 'error',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${key}`,
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok && typeof response.status === 'number' && response.status >= 500) {
      return fetch(delivery, {
        method: 'POST',
        redirect: 'error',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${key}`,
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(10000),
      });
    }
    return response;
  }
  async complete(token: string, password: string) {
    assertNewPassword(password);
    if (!/^[a-f0-9]{64}$/.test(token)) throw new BadRequestException('Invalid password recovery request.');
    const tokenHash = createHash('sha256').update(token).digest('hex');
    const candidate = await this.db.passwordReset.findUnique({ where: { tokenHash } });
    if (!candidate || candidate.consumedAt || candidate.expiresAt <= new Date()) throw new BadRequestException('This recovery link is invalid or expired.');
    const hash = await bcrypt.hash(password, 12);
    return this.db.$transaction(async tx => {
      const reset = await tx.passwordReset.findUnique({ where: { tokenHash } });
      const now = new Date();
      if (!reset || reset.consumedAt || reset.expiresAt <= now) throw new BadRequestException('This recovery link is invalid or expired.');
      const user = await tx.user.findUnique({ where: { id: reset.userId } });
      if (!user?.isActive) throw new BadRequestException('This recovery link is invalid or expired.');
      const claimed = await tx.passwordReset.updateMany({ where: { id: reset.id, consumedAt: null, expiresAt: { gt: now } }, data: { consumedAt: now } });
      if (claimed.count !== 1) throw new BadRequestException('This recovery link has already been used.');
      await tx.user.update({ where: { id: user.id }, data: { passwordHash: hash } });
      await tx.passwordReset.updateMany({ where: { userId: user.id, consumedAt: null }, data: { consumedAt: now } });
      await tx.userSession.updateMany({ where: { userId: user.id, isRevoked: false }, data: { isRevoked: true, revocationReason: 'Password recovered' } });
      return { success: true, message: 'Password updated. Sign in with your new password.' };
    });
  }
}
