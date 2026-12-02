import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { sanitizeEndpointForDisplay, sanitizeMetadataValue, sanitizeSecretString } from '../security/log-sanitizer.js';

export type AlertSeverity = 'info' | 'warning' | 'critical';

export type AlertRule =
  | 'HTTP_5XX_SPIKE'
  | 'AUTH_ABUSE_SPIKE'
  | 'RATE_LIMIT_SPIKE'
  | 'BRUTE_FORCE_LOCKOUT'
  | 'DISTRIBUTED_CREDENTIAL_ATTACK'
  | 'REFRESH_TOKEN_REUSE_DETECTED'
  | 'MALWARE_UPLOAD_DETECTED'
  | 'SCANNER_UNAVAILABLE'
  | 'DEPENDENCY_DOWN'
  | 'DEPENDENCY_RECOVERED'
  | 'EMAIL_DELIVERY_FAILED'
  | 'AUDIT_COLLECTOR_FAILURE'
  | 'RETENTION_WORKER_FAILED'
  | 'BACKUP_VERIFICATION_FAILED'
  | 'TEST_ALERT';

export interface AlertEventInput {
  rule: AlertRule;
  severity: AlertSeverity;
  title: string;
  summary: string;
  fingerprint?: string;
  metadata?: Record<string, unknown>;
  bypassDedup?: boolean;
}

export interface AlertDispatchResult {
  alertId: string;
  rule: AlertRule;
  severity: AlertSeverity;
  fingerprint: string;
  delivered: boolean;
  deduped: boolean;
  suppressedCount: number;
  attempts: number;
  statusCode?: number;
  fallbackRecorded: boolean;
  error?: string;
}

export interface AlertDeliveryStats {
  webhookConfigured: boolean;
  endpoint: string;
  sent: number;
  failed: number;
  deduped: number;
  lastSentAt?: string;
  lastFailedAt?: string;
  lastError?: string;
  activeDependencyOutages: string[];
}

interface DedupState {
  lastSentAtMs: number;
  suppressedCount: number;
}

@Injectable()
export class AlertingService implements OnModuleDestroy {
  private readonly logger = new Logger(AlertingService.name);
  private readonly dedupState = new Map<string, DedupState>();
  private readonly eventWindows = new Map<string, number[]>();
  private readonly activeOutages = new Map<string, number>();
  private readonly pendingDeliveries = new Set<Promise<unknown>>();
  private readonly alertDir = path.resolve(process.cwd(), 'storage', 'security-alerts');

  private sentCount = 0;
  private failedCount = 0;
  private dedupedCount = 0;
  private lastSentAt?: string;
  private lastFailedAt?: string;
  private lastError?: string;

  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled(this.pendingDeliveries);
  }

  private get dedupWindowMs(): number {
    const seconds = parseInt(process.env.ALERT_DEDUP_WINDOW_SECONDS || '300', 10);
    return (Number.isFinite(seconds) && seconds > 0 ? seconds : 300) * 1000;
  }

  private get spikeWindowMs(): number {
    const seconds = parseInt(process.env.ALERT_SPIKE_WINDOW_SECONDS || '60', 10);
    return (Number.isFinite(seconds) && seconds > 0 ? seconds : 60) * 1000;
  }

  private get maxRetries(): number {
    const val = parseInt(process.env.ALERT_MAX_RETRIES || '2', 10);
    return Number.isFinite(val) && val >= 0 && val <= 5 ? val : 2;
  }

  private get webhookTimeoutMs(): number {
    const val = parseInt(process.env.ALERT_WEBHOOK_TIMEOUT_MS || '5000', 10);
    return Number.isFinite(val) && val >= 200 ? val : 5000;
  }

  private get threshold5xx(): number {
    const val = parseInt(process.env.ALERT_5XX_THRESHOLD || '5', 10);
    return Number.isFinite(val) && val > 0 ? val : 5;
  }

  private get thresholdAuthDenials(): number {
    const val = parseInt(process.env.ALERT_AUTH_DENIAL_THRESHOLD || '20', 10);
    return Number.isFinite(val) && val > 0 ? val : 20;
  }

  private get thresholdRateLimits(): number {
    const val = parseInt(process.env.ALERT_RATE_LIMIT_THRESHOLD || '15', 10);
    return Number.isFinite(val) && val > 0 ? val : 15;
  }

  getStats(): AlertDeliveryStats {
    const webhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
    return {
      webhookConfigured: Boolean(webhookUrl),
      endpoint: sanitizeEndpointForDisplay(webhookUrl),
      sent: this.sentCount,
      failed: this.failedCount,
      deduped: this.dedupedCount,
      lastSentAt: this.lastSentAt,
      lastFailedAt: this.lastFailedAt,
      lastError: this.lastError,
      activeDependencyOutages: [...this.activeOutages.keys()],
    };
  }

  /**
   * Fires an operational or security alert asynchronously without blocking request handlers.
   */
  emit(input: AlertEventInput): void {
    const task = this.dispatchAlert(input).catch((err) => {
      this.logger.error(
        `Unexpected alerting failure for ${input.rule}: ${sanitizeSecretString(err?.message || 'unknown error')}`,
      );
    });
    this.pendingDeliveries.add(task);
    void task.finally(() => this.pendingDeliveries.delete(task));
  }

  /**
   * Tracks HTTP status anomaly spikes (5xx server errors, 401/403 auth abuse, 429 rate-limit bursts)
   * using bounded sliding windows and emits deduplicated spike alerts when thresholds are crossed.
   */
  recordHttpStatus(status: number, context?: { method?: string; route?: string; ip?: string }): void {
    if (status >= 500) {
      const count = this.bumpWindow('http_5xx');
      if (count >= this.threshold5xx) {
        this.emit({
          rule: 'HTTP_5XX_SPIKE',
          severity: 'critical',
          title: 'HTTP 5xx error spike detected',
          summary: `Observed ${count} server errors within ${Math.round(this.spikeWindowMs / 1000)}s.`,
          fingerprint: 'http_5xx_spike',
          metadata: {
            count,
            windowSeconds: Math.round(this.spikeWindowMs / 1000),
            lastStatus: status,
            method: context?.method,
            route: context?.route,
          },
        });
      }
      return;
    }

    if (status === 401 || status === 403) {
      const count = this.bumpWindow('http_auth_denials');
      if (count >= this.thresholdAuthDenials) {
        this.emit({
          rule: 'AUTH_ABUSE_SPIKE',
          severity: 'warning',
          title: 'Elevated 401/403 authorization failures detected',
          summary: `Observed ${count} unauthorized/forbidden responses within ${Math.round(this.spikeWindowMs / 1000)}s.`,
          fingerprint: 'http_auth_denial_spike',
          metadata: {
            count,
            windowSeconds: Math.round(this.spikeWindowMs / 1000),
            lastStatus: status,
            method: context?.method,
            route: context?.route,
            clientIp: context?.ip,
          },
        });
      }
      return;
    }

    if (status === 429) {
      const count = this.bumpWindow('http_429');
      if (count >= this.thresholdRateLimits) {
        this.emit({
          rule: 'RATE_LIMIT_SPIKE',
          severity: 'warning',
          title: 'Rate-limit rejection spike (HTTP 429)',
          summary: `Observed ${count} throttled requests within ${Math.round(this.spikeWindowMs / 1000)}s.`,
          fingerprint: 'http_429_spike',
          metadata: {
            count,
            windowSeconds: Math.round(this.spikeWindowMs / 1000),
            method: context?.method,
            route: context?.route,
            clientIp: context?.ip,
          },
        });
      }
    }
  }

  /**
   * Emits transition-aware dependency outage/recovery alerts so brief polling checks
   * do not repeat identical notifications while an outage remains ongoing.
   */
  notifyDependencyState(
    dependency: string,
    healthy: boolean,
    reason?: string,
  ): void {
    const depKey = dependency.trim().toLowerCase();
    if (!healthy) {
      const alreadyDown = this.activeOutages.has(depKey);
      if (!alreadyDown) {
        this.activeOutages.set(depKey, Date.now());
      }
      this.emit({
        rule: 'DEPENDENCY_DOWN',
        severity: 'critical',
        title: `Critical dependency unavailable: ${dependency}`,
        summary: reason ? sanitizeSecretString(reason) : `${dependency} readiness check failed.`,
        fingerprint: `dep_down:${depKey}`,
        metadata: { dependency: depKey, state: 'down' },
      });
    } else if (this.activeOutages.has(depKey)) {
      const downSince = this.activeOutages.get(depKey)!;
      this.activeOutages.delete(depKey);
      // Clear cooldown on recovery transition so subsequent outage transitions re-alert cleanly.
      this.dedupState.delete(`DEPENDENCY_DOWN:dep_down:${depKey}`);
      this.emit({
        rule: 'DEPENDENCY_RECOVERED',
        severity: 'info',
        title: `Dependency recovered: ${dependency}`,
        summary: `${dependency} connectivity restored after ${Math.round((Date.now() - downSince) / 1000)}s.`,
        fingerprint: `dep_recovered:${depKey}`,
        bypassDedup: true,
        metadata: {
          dependency: depKey,
          state: 'up',
          outageDurationSeconds: Math.max(0, Math.round((Date.now() - downSince) / 1000)),
        },
      });
    }
  }

  /**
   * Dispatches a synthetic test alert through the active delivery channel to verify
   * end-to-end production alerting reachability.
   */
  async sendTestAlert(initiatedBy?: string): Promise<AlertDispatchResult> {
    return this.dispatchAlert({
      rule: 'TEST_ALERT',
      severity: 'info',
      title: 'DocMatrix synthetic release-gate alert verification',
      summary: 'Synthetic operational alert verification check.',
      fingerprint: `test:${Date.now()}`,
      bypassDedup: true,
      metadata: {
        verification: true,
        initiatedBy: initiatedBy || 'release-gate',
      },
    });
  }

  async dispatchAlert(input: AlertEventInput): Promise<AlertDispatchResult> {
    const fingerprint = `${input.rule}:${input.fingerprint || 'global'}`;
    const now = Date.now();
    const alertId = randomUUID();

    let priorSuppressed = 0;
    if (!input.bypassDedup) {
      const existing = this.dedupState.get(fingerprint);
      if (existing && now - existing.lastSentAtMs < this.dedupWindowMs) {
        existing.suppressedCount += 1;
        this.dedupedCount += 1;
        return {
          alertId,
          rule: input.rule,
          severity: input.severity,
          fingerprint,
          delivered: false,
          deduped: true,
          suppressedCount: existing.suppressedCount,
          attempts: 0,
          fallbackRecorded: false,
        };
      }
      if (existing) {
        priorSuppressed = existing.suppressedCount;
      }
      this.pruneDedupMap();
      this.dedupState.set(fingerprint, { lastSentAtMs: now, suppressedCount: 0 });
    }

    const sanitizedTitle = sanitizeSecretString(input.title);
    const sanitizedSummary = sanitizeSecretString(input.summary);
    const sanitizedMeta = sanitizeMetadataValue(input.metadata || {}) as Record<string, unknown>;

    const payload = {
      id: alertId,
      timestamp: new Date(now).toISOString(),
      service: 'docmatrix-backend',
      environment: process.env.NODE_ENV || 'development',
      rule: input.rule,
      severity: input.severity,
      fingerprint,
      title: sanitizedTitle,
      summary: sanitizedSummary,
      text: `[${input.severity.toUpperCase()}] [${input.rule}] ${sanitizedTitle}: ${sanitizedSummary}`,
      suppressedSinceLastAlert: priorSuppressed,
      metadata: sanitizedMeta,
    };

    const logMsg = `OPS_ALERT [${input.severity.toUpperCase()}] [${input.rule}] ${sanitizedTitle} - ${sanitizedSummary} (suppressed=${priorSuppressed})`;
    if (input.severity === 'critical') {
      this.logger.error(logMsg);
    } else if (input.severity === 'warning') {
      this.logger.warn(logMsg);
    } else {
      this.logger.log(logMsg);
    }

    const rawWebhookUrl = process.env.ALERT_WEBHOOK_URL?.trim();
    if (!rawWebhookUrl) {
      const fallbackRecorded = this.recordFallbackAlert({ ...payload, deliveryStatus: 'unconfigured_local_only' });
      return {
        alertId,
        rule: input.rule,
        severity: input.severity,
        fingerprint,
        delivered: false,
        deduped: false,
        suppressedCount: priorSuppressed,
        attempts: 0,
        fallbackRecorded,
        error: 'ALERT_WEBHOOK_URL is not configured.',
      };
    }

    let webhookUrl: URL;
    try {
      webhookUrl = new URL(rawWebhookUrl);
      if (webhookUrl.username || webhookUrl.password) {
        throw new Error('Alert webhook URL must not contain embedded credentials.');
      }
      if (process.env.NODE_ENV === 'production' && webhookUrl.protocol !== 'https:') {
        throw new Error('Production alert webhook URL must use HTTPS.');
      }
      if (!['http:', 'https:'].includes(webhookUrl.protocol)) {
        throw new Error('Alert webhook URL must use HTTP or HTTPS.');
      }
    } catch (err: any) {
      const errMsg = sanitizeSecretString(err?.message || 'Invalid ALERT_WEBHOOK_URL');
      this.failedCount += 1;
      this.lastFailedAt = new Date().toISOString();
      this.lastError = errMsg;
      const fallbackRecorded = this.recordFallbackAlert({ ...payload, deliveryStatus: 'invalid_url', error: errMsg });
      this.logger.error(`Alert delivery aborted: ${errMsg}`);
      return {
        alertId,
        rule: input.rule,
        severity: input.severity,
        fingerprint,
        delivered: false,
        deduped: false,
        suppressedCount: priorSuppressed,
        attempts: 0,
        fallbackRecorded,
        error: errMsg,
      };
    }

    const apiKey = process.env.ALERT_WEBHOOK_API_KEY?.trim();
    const maxAttempts = this.maxRetries + 1;
    let lastStatusCode: number | undefined;
    let lastFailureMessage = 'Alert delivery failed';

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const response = await fetch(webhookUrl, {
          method: 'POST',
          redirect: 'error',
          signal: AbortSignal.timeout(this.webhookTimeoutMs),
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': alertId,
            ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify(payload),
        });

        lastStatusCode = response.status;
        if (response.ok) {
          this.sentCount += 1;
          this.lastSentAt = new Date().toISOString();
          this.lastError = undefined;
          return {
            alertId,
            rule: input.rule,
            severity: input.severity,
            fingerprint,
            delivered: true,
            deduped: false,
            suppressedCount: priorSuppressed,
            attempts: attempt,
            statusCode: response.status,
            fallbackRecorded: false,
          };
        }

        lastFailureMessage = `Alert receiver returned HTTP ${response.status}`;
        // Do not retry permanent client configuration errors (except 408/429).
        if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
          break;
        }
      } catch (err: any) {
        lastFailureMessage = sanitizeSecretString(err?.message || 'Network/timeout error during alert delivery');
      }

      if (attempt < maxAttempts) {
        const backoffMs = Math.min(2000, 150 * 2 ** (attempt - 1));
        await new Promise((resolve) => setTimeout(resolve, backoffMs));
      }
    }

    this.failedCount += 1;
    this.lastFailedAt = new Date().toISOString();
    this.lastError = lastFailureMessage;
    const fallbackRecorded = this.recordFallbackAlert({
      ...payload,
      deliveryStatus: 'delivery_failed',
      error: lastFailureMessage,
      statusCode: lastStatusCode,
    });
    this.logger.error(
      `Alert delivery failed after ${maxAttempts} attempt(s) for [${input.rule}] (${sanitizeEndpointForDisplay(rawWebhookUrl)}): ${lastFailureMessage}`,
    );

    return {
      alertId,
      rule: input.rule,
      severity: input.severity,
      fingerprint,
      delivered: false,
      deduped: false,
      suppressedCount: priorSuppressed,
      attempts: maxAttempts,
      statusCode: lastStatusCode,
      fallbackRecorded,
      error: lastFailureMessage,
    };
  }

  private bumpWindow(key: string): number {
    const now = Date.now();
    const cutoff = now - this.spikeWindowMs;
    const timestamps = (this.eventWindows.get(key) || []).filter((ts) => ts > cutoff);
    timestamps.push(now);
    this.eventWindows.set(key, timestamps);
    return timestamps.length;
  }

  private pruneDedupMap(): void {
    if (this.dedupState.size < 500) return;
    const cutoff = Date.now() - this.dedupWindowMs;
    for (const [k, state] of this.dedupState.entries()) {
      if (state.lastSentAtMs < cutoff) {
        this.dedupState.delete(k);
      }
    }
  }

  private recordFallbackAlert(record: Record<string, unknown>): boolean {
    try {
      if (!fs.existsSync(this.alertDir)) {
        fs.mkdirSync(this.alertDir, { recursive: true });
      }
      const file = path.join(this.alertDir, 'alerts.jsonl');
      fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf-8');
      return true;
    } catch (err: any) {
      this.logger.error(`Failed writing local fallback alert archive: ${sanitizeSecretString(err?.message || 'io error')}`);
      return false;
    }
  }
}
