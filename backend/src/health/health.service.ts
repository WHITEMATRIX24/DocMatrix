import { Inject, Injectable, Optional } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service.js';
import { RateLimiterService } from '../common/services/rate-limiter.service.js';
import { StorageService } from '../storage/storage.service.js';
import { MalwareScannerService } from '../storage/malware-scanner.service.js';
import { AuditLogService } from '../common/services/audit-log.service.js';
import { AlertingService } from '../common/services/alerting.service.js';
import { MetricsService } from '../common/services/metrics.service.js';
import { inspectInfrastructureConfig } from '../common/config/production-security.config.js';

export type ReadinessProbeState = 'ok' | 'skipped' | 'error';

export interface ReadinessResponse {
  status: 'ready' | 'not_ready';
  ready: boolean;
  httpStatus: 200 | 503;
  timestamp: string;
  durationMs: number;
  checks: {
    database: 'ok' | 'error';
    redis: ReadinessProbeState;
    storage: ReadinessProbeState;
    scanner: ReadinessProbeState;
  };
}

interface InternalCheckOutcome {
  state: ReadinessProbeState;
  critical: boolean;
}

const MAX_HEALTH_TIMEOUT_MS = 2500;

async function withStrictTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(onTimeout()), timeoutMs);
      }),
    ]);
  } catch {
    return onTimeout();
  } finally {
    if (timer) clearTimeout(timer);
  }
}

@Injectable()
export class HealthService {
  private inFlightReadiness?: Promise<ReadinessResponse>;

  constructor(
    @Optional() @Inject(PrismaService) private readonly prisma?: PrismaService,
    @Optional() @Inject(RateLimiterService) private readonly rateLimiter?: RateLimiterService,
    @Optional() @Inject(StorageService) private readonly storage?: StorageService,
    @Optional() @Inject(MalwareScannerService) private readonly scanner?: MalwareScannerService,
    @Optional() @Inject(AuditLogService) private readonly auditLog?: AuditLogService,
    @Optional() @Inject(AlertingService) private readonly alerting?: AlertingService,
    @Optional() @Inject(MetricsService) private readonly metrics?: MetricsService,
  ) {}

  getMetricsSnapshot() {
    const alertStats = this.alerting?.getStats() || null;
    if (this.metrics) {
      return this.metrics.getSnapshot(alertStats);
    }
    const mem = process.memoryUsage();
    return {
      status: 'ok' as const,
      service: 'docmatrix-backend',
      environment: process.env.NODE_ENV || 'development',
      timestamp: new Date().toISOString(),
      uptimeSeconds: Math.round(process.uptime()),
      memory: {
        rssBytes: mem.rss,
        heapUsedBytes: mem.heapUsed,
        heapTotalBytes: mem.heapTotal,
        externalBytes: mem.external,
      },
      eventLoopDelayMs: { p50: 0, p95: 0, max: 0 },
      http: {
        inFlight: 0,
        totalRequests: 0,
        status2xx: 0,
        status4xx: 0,
        status5xx: 0,
        errorRatePercent: 0,
        latencyMs: { sampleCount: 0, p50: 0, p95: 0, p99: 0, max: 0 },
      },
      alerts: alertStats,
    };
  }

  getPrometheusMetrics(): string {
    const alertStats = this.alerting?.getStats() || null;
    if (this.metrics) {
      return this.metrics.formatPrometheus(alertStats);
    }
    const snap = this.getMetricsSnapshot();
    return `docmatrix_http_requests_total ${snap.http.totalRequests}\ndocmatrix_process_resident_memory_bytes ${snap.memory.rssBytes}\n`;
  }

  private get probeTimeoutMs(): number {
    const raw = parseInt(process.env.HEALTH_CHECK_TIMEOUT_MS || String(MAX_HEALTH_TIMEOUT_MS), 10);
    if (!Number.isFinite(raw)) return MAX_HEALTH_TIMEOUT_MS;
    return Math.min(MAX_HEALTH_TIMEOUT_MS, Math.max(250, raw));
  }

  /**
   * Pure process liveness check. Never waits on external network dependencies
   * (DB, Redis, S3, ClamAV, webhooks) so transient downstream blips never trigger
   * unnecessary container restart loops. Exposes no internal hostnames or secrets.
   */
  getLiveness() {
    return {
      status: 'ok' as const,
      timestamp: new Date().toISOString(),
    };
  }

  /**
   * Readiness probe with strict <=2,500ms bounded timeouts and concurrent request coalescing.
   * Reports 503 { status: "not_ready", checks } whenever any required dependency fails or times out.
   * Never exposes database URLs, credentials, internal hostnames, or stack traces.
   */
  async getReadiness(): Promise<ReadinessResponse> {
    if (this.inFlightReadiness) {
      return this.inFlightReadiness;
    }

    this.inFlightReadiness = this.runReadinessChecks().finally(() => {
      this.inFlightReadiness = undefined;
    });
    return this.inFlightReadiness;
  }

  private async runReadinessChecks(): Promise<ReadinessResponse> {
    const started = performance.now();
    const timeoutMs = this.probeTimeoutMs;
    const isProduction = process.env.NODE_ENV === 'production';
    const configReport = inspectInfrastructureConfig(process.env);

    const [dbOutcome, redisOutcome, storageOutcome, scannerOutcome] = await Promise.all([
      withStrictTimeout(this.checkDatabase(timeoutMs), timeoutMs, () => ({ state: 'error' as const, critical: true })),
      withStrictTimeout(this.checkRedis(timeoutMs, isProduction), timeoutMs, () => ({
        state: 'error' as const,
        critical: isProduction || (process.env.RATE_LIMIT_STORE || '').toLowerCase() === 'redis' || Boolean(process.env.REDIS_URL?.trim()),
      })),
      withStrictTimeout(this.checkStorage(timeoutMs, isProduction), timeoutMs, () => ({
        state: 'error' as const,
        critical: true,
      })),
      withStrictTimeout(this.checkScanner(timeoutMs, isProduction), timeoutMs, () => ({
        state: 'error' as const,
        critical: isProduction || process.env.SCANNER_REQUIRED === 'true',
      })),
    ]);

    const configInvalid =
      isProduction &&
      (configReport.database.issues.length > 0 ||
        configReport.redis.issues.length > 0 ||
        configReport.storage.issues.length > 0 ||
        configReport.email.issues.length > 0 ||
        configReport.audit.issues.length > 0 ||
        configReport.backup.issues.length > 0 ||
        configReport.alerting.issues.length > 0);

    const failedCritical =
      dbOutcome.state !== 'ok' ||
      (redisOutcome.critical && redisOutcome.state !== 'ok') ||
      (storageOutcome.critical && storageOutcome.state !== 'ok') ||
      (scannerOutcome.critical && scannerOutcome.state !== 'ok') ||
      configInvalid;

    const ready = !failedCritical;

    return {
      status: ready ? 'ready' : 'not_ready',
      ready,
      httpStatus: ready ? 200 : 503,
      timestamp: new Date().toISOString(),
      durationMs: Math.round(performance.now() - started),
      checks: {
        database: dbOutcome.state === 'ok' ? 'ok' : 'error',
        redis: redisOutcome.state,
        storage: storageOutcome.state,
        scanner: scannerOutcome.state,
      },
    };
  }

  private async checkDatabase(timeoutMs: number): Promise<InternalCheckOutcome> {
    if (!this.prisma) {
      return { state: 'error', critical: true };
    }
    const res = await this.prisma.checkHealth(timeoutMs);
    return { state: res.status === 'up' ? 'ok' : 'error', critical: true };
  }

  private async checkRedis(timeoutMs: number, isProduction: boolean): Promise<InternalCheckOutcome> {
    const storeMode = (process.env.RATE_LIMIT_STORE || '').toLowerCase();
    const hasRedisUrl = Boolean(process.env.REDIS_URL?.trim());
    const critical = isProduction || storeMode === 'redis' || hasRedisUrl;

    if (!this.rateLimiter) {
      return { state: critical ? 'error' : 'skipped', critical };
    }

    const res = await this.rateLimiter.checkRedisHealth(timeoutMs);
    if (res.status === 'skipped') {
      return { state: 'skipped', critical: false };
    }
    return { state: res.status === 'up' ? 'ok' : 'error', critical };
  }

  private async checkStorage(timeoutMs: number, isProduction: boolean): Promise<InternalCheckOutcome> {
    if (!this.storage) {
      return { state: 'error', critical: true };
    }

    const res = await this.storage.checkStorageHealth(timeoutMs);
    const critical = isProduction || res.provider === 's3' || res.status === 'down';
    return { state: res.status === 'up' ? 'ok' : 'error', critical };
  }

  private async checkScanner(timeoutMs: number, isProduction: boolean): Promise<InternalCheckOutcome> {
    const required = isProduction || process.env.SCANNER_REQUIRED === 'true';
    if (!this.scanner) {
      return { state: required ? 'error' : 'skipped', critical: required };
    }

    const res = await this.scanner.checkHealth(timeoutMs);
    if (res.status === 'skipped') {
      return { state: 'skipped', critical: false };
    }
    return { state: res.status === 'up' ? 'ok' : 'error', critical: res.required };
  }
}
