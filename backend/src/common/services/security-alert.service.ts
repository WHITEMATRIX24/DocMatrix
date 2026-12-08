import { Inject, Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { RateLimiterService } from './rate-limiter.service.js';
import { AuditLogService } from './audit-log.service.js';

@Injectable()
export class SecurityAlertService {
  constructor(@Inject(RateLimiterService) private readonly limits: RateLimiterService,
    @Inject(AuditLogService) private readonly audit: AuditLogService) {}
  async observe(status: number, ip?: string) {
    const key = createHash('sha256').update(this.limits.getIpSubnetPrefix(ip || 'unknown')).digest('hex');
    const threshold = status === 429 ? 20 : 30;
    const result = await this.limits.consume(`security-spike:${status}:${key}`, threshold, 300);
    if (result.allowed) return;
    const cooldown = await this.limits.consume(`security-alert:${status}:${key}`, 1, 300);
    if (!cooldown.allowed) return;
    await this.audit.recordRequest({ module: 'Security', action: 'SECURITY_SPIKE_ALERT',
      description: `Repeated ${status} responses exceeded the five-minute threshold.`,
      severity: 'error', outcome: 'BLOCKED', metadata: { status, threshold, windowSeconds: 300, sourceFingerprint: key } });
  }
}
