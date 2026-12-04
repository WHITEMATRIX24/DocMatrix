import { Inject, Injectable, Logger, OnModuleDestroy, Optional, ServiceUnavailableException } from '@nestjs/common';
import type { Request } from 'express';
import { isIP } from 'node:net';
import { RateLimitStore } from './rate-limit-store.interface.js';
import { MemoryRateLimitStore } from './memory-rate-limit.store.js';
import { RedisRateLimitStore } from './redis-rate-limit.store.js';
import { AlertingService } from './alerting.service.js';
import { sanitizeSecretString } from '../security/log-sanitizer.js';

export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  retryAfterSeconds: number;
  resetAt: number;
}

export interface LoginLockResult {
  locked: boolean;
  retryAfterSeconds: number;
  reason?: 'ip_account_lockout' | 'distributed_attack_protection';
}

@Injectable()
export class RateLimiterService implements OnModuleDestroy {
  private readonly logger = new Logger(RateLimiterService.name);
  private store: RateLimitStore;
  private readonly healthFallbackStore = new MemoryRateLimitStore();
  private readonly isMultiInstanceProduction: boolean;

  /**
   * Production always fails closed (cannot be disabled via RATE_LIMIT_FAIL_CLOSED=false).
   * Non-production environments fail closed whenever RATE_LIMIT_FAIL_CLOSED=true.
   */
  private shouldFailClosed(): boolean {
    if (process.env.NODE_ENV === 'production') {
      return true;
    }
    return process.env.RATE_LIMIT_FAIL_CLOSED === 'true';
  }

  constructor(@Optional() @Inject(AlertingService) private readonly alerting?: AlertingService) {
    const redisUrl = process.env.REDIS_URL;
    const storeType = process.env.RATE_LIMIT_STORE?.toLowerCase();
    this.isMultiInstanceProduction = process.env.NODE_ENV === 'production' && (storeType === 'redis' || !!redisUrl);

    if (process.env.NODE_ENV === 'production' && (!redisUrl || storeType !== 'redis')) throw new Error('Production requires RATE_LIMIT_STORE=redis and REDIS_URL.');
    if (redisUrl || storeType === 'redis') {
      if (redisUrl) {
        this.logger.log('Initializing Redis rate-limit store for multi-instance backend deployment.');
        this.store = new RedisRateLimitStore(redisUrl, (healthy, reason) => {
          this.alerting?.notifyDependencyState('redis', healthy, reason);
        });
      } else {
        this.logger.warn('RATE_LIMIT_STORE is set to "redis" but REDIS_URL is not defined. Falling back to memory with warning.');
        this.store = new MemoryRateLimitStore();
      }
    } else {
      this.logger.log('Initializing in-memory rate-limit store (Local/Single-instance mode).');
      this.store = new MemoryRateLimitStore();
    }
  }

  async checkRedisHealth(timeoutMs = 1500): Promise<{
    configured: boolean;
    store: string;
    status: 'up' | 'down' | 'skipped';
    latencyMs?: number;
    error?: string;
  }> {
    const storeType = process.env.RATE_LIMIT_STORE?.toLowerCase() || 'memory';
    const hasRedisUrl = Boolean(process.env.REDIS_URL?.trim());
    if (!(this.store instanceof RedisRateLimitStore)) {
      if (storeType === 'redis' || hasRedisUrl || process.env.NODE_ENV === 'production') {
        return {
          configured: hasRedisUrl,
          store: this.getStoreName(),
          status: 'down',
          error: 'Redis rate-limit store is required but inactive.',
        };
      }
      return {
        configured: false,
        store: this.getStoreName(),
        status: 'skipped',
      };
    }

    const result = await this.store.ping(timeoutMs);
    return {
      configured: true,
      store: this.getStoreName(),
      status: result.status,
      latencyMs: result.latencyMs,
      error: result.error,
    };
  }

  /**
   * Allows injecting a custom store for testing.
   */
  setStore(customStore: RateLimitStore): void {
    this.store = customStore;
  }

  getStoreName(): string {
    return this.store.name;
  }

  async onModuleDestroy(): Promise<void> {
    if (this.store) {
      await this.store.destroy();
    }
    await this.healthFallbackStore.destroy();
  }

  // Configuration getters with safe defaults
  get defaultTtlSeconds(): number {
    const val = parseInt(process.env.THROTTLE_TTL || '60', 10);
    return isNaN(val) || val <= 0 ? 60 : val;
  }

  get defaultLimit(): number {
    const val = parseInt(process.env.THROTTLE_LIMIT || '100', 10);
    return isNaN(val) || val <= 0 ? 100 : val;
  }

  get authLimit(): number {
    const val = parseInt(process.env.THROTTLE_AUTH_LIMIT || '5', 10);
    return isNaN(val) || val <= 0 ? 5 : val;
  }

  get bruteForceMaxFailures(): number {
    const val = parseInt(process.env.BRUTE_FORCE_MAX_FAILURES || '5', 10);
    return isNaN(val) || val <= 0 ? 5 : val;
  }

  get bruteForceLockoutSeconds(): number {
    const val = parseInt(process.env.BRUTE_FORCE_LOCKOUT_SECONDS || '900', 10);
    return isNaN(val) || val <= 0 ? 900 : val; // 15 minutes default
  }

  /**
   * Normalizes an IP address, handling IPv6 mapped IPv4 and loopbacks safely.
   */
  normalizeIp(rawIp?: string | null): string {
    if (!rawIp || typeof rawIp !== 'string') return '127.0.0.1';
    let ip = rawIp.trim().toLowerCase();

    // Handle bracketed IPv6 with port e.g. [2001:db8::1]:443
    if (ip.startsWith('[') && ip.includes(']:')) {
      ip = ip.substring(1, ip.indexOf(']:'));
    }

    // Strip port if present in IPv4 (e.g. 1.2.3.4:5678)
    if (ip.includes('.') && ip.includes(':')) {
      const parts = ip.split(':');
      if (parts.length === 2) {
        ip = parts[0];
      }
    }

    // Convert IPv6 loopback
    if (ip === '::1') return '127.0.0.1';

    // Convert IPv4-mapped IPv6 (::ffff:192.168.1.1)
    if (ip.startsWith('::ffff:')) {
      ip = ip.substring(7);
    }

    // Strip brackets
    ip = ip.replace(/^\[|\]$/g, '');

    return ip || '127.0.0.1';
  }

  /**
   * Groups IPv6 addresses by /64 subnet prefix to prevent rate-limit evasion
   * by rotating among billions of host addresses within a single allocation.
   */
  getIpSubnetPrefix(ip: string): string {
    const normalized = this.normalizeIp(ip);
    if (isIP(normalized) === 6) {
      const [left, right] = normalized.split('::');
      const head = left ? left.split(':') : [];
      const tail = right ? right.split(':') : [];
      const parts = normalized.includes('::') ? [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail] : head;
      const prefix = parts.slice(0, 4).map(part => parseInt(part, 16).toString(16)).join(':');
      return `${prefix}::/64`;
    }
    return normalized;
  }

  /**
   * Safely extracts client IP from request, relying on Express's framework-verified
   * `req.ip` (governed by configured `trust proxy`).
   */
  getClientIp(req: Request): string {
    // When trust proxy is configured on Express, req.ip is the verified client IP.
    const socketIp = (req as any).ip || req.socket?.remoteAddress;
    return this.normalizeIp(socketIp);
  }

  /**
   * Consumes a rate limit point for the specified key within the TTL window.
   */
  async consume(key: string, limit: number, ttlSeconds: number): Promise<RateLimitResult> {
    const now = Date.now();

    try {
      const res = await this.store.increment(key, ttlSeconds);
      const remaining = Math.max(0, limit - res.count);
      const resetAt = now + res.ttlRemainingSeconds * 1000;

      if (res.count > limit) {
        return {
          allowed: false,
          limit,
          remaining: 0,
          retryAfterSeconds: Math.max(1, res.ttlRemainingSeconds),
          resetAt,
        };
      }

      return {
        allowed: true,
        limit,
        remaining,
        retryAfterSeconds: 0,
        resetAt,
      };
    } catch (err: any) {
      const safeErr = sanitizeSecretString(err?.message || 'Rate-limit store failure');
      this.alerting?.notifyDependencyState('redis', false, safeErr);

      // Health probes must keep per-IP abuse throttling via local memory even when Redis is unavailable,
      // so liveness never 503s and readiness returns structured dependency status instead of a guard error.
      if (key.startsWith('rl:health:')) {
        const res = await this.healthFallbackStore.increment(key, ttlSeconds);
        const remaining = Math.max(0, limit - res.count);
        const resetAt = now + res.ttlRemainingSeconds * 1000;
        return {
          allowed: res.count <= limit,
          limit,
          remaining,
          retryAfterSeconds: res.count > limit ? Math.max(1, res.ttlRemainingSeconds) : 0,
          resetAt,
        };
      }

      if (this.shouldFailClosed()) {
        this.logger.error(
          `CRITICAL: Rate-limit store failure under fail-closed policy (env=${process.env.NODE_ENV || 'unknown'}, multiInstanceProd=${this.isMultiInstanceProduction}): ${safeErr}`,
        );
        throw new ServiceUnavailableException('Rate-limiting infrastructure unavailable. Request rejected.');
      }
      this.logger.warn(`Rate-limit store error (local fallback): ${safeErr}`);

      // Safe fallback under non-production or default fail-open policy
      return {
        allowed: true,
        limit,
        remaining: 1,
        retryAfterSeconds: 0,
        resetAt: now + ttlSeconds * 1000,
      };
    }
  }

  /**
   * Safer Login Brute-Force Check:
   * Protects against Denial-of-Service lockout abuse.
   * Locks out the offending IP+Account tuple, NOT the legitimate user's entire account from all IPs.
   */
  async isLoginLocked(ip: string, email: string): Promise<LoginLockResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const ipPrefix = this.getIpSubnetPrefix(ip);
    const ipAccountKey = `bf:ip_acc:${ipPrefix}:${normalizedEmail}`;
    const accountKey = `bf:acc:${normalizedEmail}`;

    try {
      // 1. Check if this specific IP prefix is locked out for this account
      const ipLock = await this.store.get(ipAccountKey);
      if (ipLock && ipLock.count >= this.bruteForceMaxFailures && ipLock.ttlRemainingSeconds > 0) {
        return {
          locked: true,
          retryAfterSeconds: ipLock.ttlRemainingSeconds,
          reason: 'ip_account_lockout',
        };
      }

      // 2. Check for distributed attack across many IPs (>20 failures in 15 mins)
      const globalAccount = await this.store.get(accountKey);
      const distributedThreshold = this.bruteForceMaxFailures * 4; // e.g. 20 attempts
      if (globalAccount && globalAccount.count >= distributedThreshold && globalAccount.ttlRemainingSeconds > 0) {
        return {
          locked: true,
          retryAfterSeconds: globalAccount.ttlRemainingSeconds,
          reason: 'distributed_attack_protection',
        };
      }

      return { locked: false, retryAfterSeconds: 0 };
    } catch (err: any) {
      const safeErr = sanitizeSecretString(err?.message || 'Authentication protection store failure');
      this.alerting?.notifyDependencyState('redis', false, safeErr);
      this.logger.error(`Failed to check login lock status: ${safeErr}`);
      if (this.shouldFailClosed() || this.store.name === 'redis') {
        throw new ServiceUnavailableException('Authentication protection unavailable.');
      }
      return { locked: false, retryAfterSeconds: 0 };
    }
  }

  /**
   * Records a failed login attempt and applies a targeted lockout to the offending IP.
   */
  async recordFailedLogin(ip: string, email: string): Promise<LoginLockResult> {
    const normalizedEmail = email.trim().toLowerCase();
    const ipPrefix = this.getIpSubnetPrefix(ip);
    const ipAccountKey = `bf:ip_acc:${ipPrefix}:${normalizedEmail}`;
    const accountKey = `bf:acc:${normalizedEmail}`;
    const lockoutTtl = this.bruteForceLockoutSeconds;

    try {
      // Increment failures for this specific IP+Account
      const ipResult = await this.store.increment(ipAccountKey, lockoutTtl);

      // Increment global account failure counter
      const accResult = await this.store.increment(accountKey, lockoutTtl);

      if (ipResult.count >= this.bruteForceMaxFailures) {
        this.logger.warn(
          `Security Notice: Brute-force threshold (${ipResult.count}) exceeded for IP ${ipPrefix} on account ${normalizedEmail}. Targeted lockout active for ${ipResult.ttlRemainingSeconds}s.`,
        );
        this.alerting?.emit({
          rule: 'BRUTE_FORCE_LOCKOUT',
          severity: 'warning',
          title: 'Login brute-force threshold exceeded',
          summary: `Targeted lockout triggered for IP ${ipPrefix} (${ipResult.count} failed attempts).`,
          fingerprint: `bf:${ipPrefix}:${normalizedEmail}`,
          metadata: { ipPrefix, failures: ipResult.count, lockoutSeconds: ipResult.ttlRemainingSeconds },
        });
        return {
          locked: true,
          retryAfterSeconds: ipResult.ttlRemainingSeconds,
          reason: 'ip_account_lockout',
        };
      }

      const distributedThreshold = this.bruteForceMaxFailures * 4;
      if (accResult.count >= distributedThreshold) {
        this.logger.warn(
          `Security Notice: Distributed credential attack detected on account ${normalizedEmail} (${accResult.count} failures). Temporary global protection active.`,
        );
        this.alerting?.emit({
          rule: 'DISTRIBUTED_CREDENTIAL_ATTACK',
          severity: 'critical',
          title: 'Distributed credential attack protection activated',
          summary: `Distributed login failures (${accResult.count}) exceeded threshold for an account.`,
          fingerprint: `dist_bf:${normalizedEmail}`,
          metadata: { failures: accResult.count, lockoutSeconds: accResult.ttlRemainingSeconds },
        });
        return {
          locked: true,
          retryAfterSeconds: accResult.ttlRemainingSeconds,
          reason: 'distributed_attack_protection',
        };
      }

      return { locked: false, retryAfterSeconds: 0 };
    } catch (err: any) {
      const safeErr = sanitizeSecretString(err?.message || 'Authentication protection store failure');
      this.alerting?.notifyDependencyState('redis', false, safeErr);
      this.logger.error(`Failed to record failed login: ${safeErr}`);
      if (this.shouldFailClosed() || this.store.name === 'redis') {
        throw new ServiceUnavailableException('Authentication protection unavailable.');
      }
      return { locked: false, retryAfterSeconds: 0 };
    }
  }

  /**
   * Successful login clears the failure records for this IP and account.
   */
  async recordSuccessfulLogin(ip: string, email: string): Promise<void> {
    const normalizedEmail = email.trim().toLowerCase();
    const ipPrefix = this.getIpSubnetPrefix(ip);
    const ipAccountKey = `bf:ip_acc:${ipPrefix}:${normalizedEmail}`;
    const accountKey = `bf:acc:${normalizedEmail}`;

    try {
      await this.store.delete(ipAccountKey);
      await this.store.delete(accountKey);
    } catch (err: any) {
      this.logger.warn(`Failed to clear brute-force records on successful login: ${err.message}`);
    }
  }
}
