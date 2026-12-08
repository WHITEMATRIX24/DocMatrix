import { AccountRequestService } from './account-request.service.js';
import { assertNewPassword } from './password.policy.js';
import { Injectable, Inject, BadRequestException, ServiceUnavailableException, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service.js';
@Injectable()
export class PasswordRecoveryService {
  constructor(@Inject(PrismaService) private readonly db: PrismaService, @Optional() @Inject(AccountRequestService) private readonly requests?: AccountRequestService) {}
  async request(email: string) {
    const endpoint = process.env.PASSWORD_RESET_DELIVERY_URL;
    const key = process.env.PASSWORD_RESET_DELIVERY_KEY;
    const appUrl = process.env.PUBLIC_APP_URL;
    if (!endpoint || !key || !appUrl) throw new ServiceUnavailableException('Password recovery is not configured. Contact your clinic administrator.');
    let delivery: URL, origin: URL;
    try { delivery = new URL(endpoint); origin = new URL(appUrl); } catch { throw new ServiceUnavailableException('Password recovery configuration is invalid.'); }
    if (process.env.NODE_ENV === 'production' && (delivery.protocol !== 'https:' || origin.protocol !== 'https:')) throw new ServiceUnavailableException('Secure password recovery delivery is required.');
    if (!this.requests) throw new ServiceUnavailableException('Account request processor is unavailable.');
    return this.requests.enqueue('RESET', email);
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
