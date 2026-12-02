import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import type { AlertDeliveryStats } from './alerting.service.js';

type LoopDelayMonitor = ReturnType<typeof monitorEventLoopDelay>;

export interface MetricsSnapshot {
  status: 'ok';
  service: string;
  environment: string;
  timestamp: string;
  uptimeSeconds: number;
  memory: {
    rssBytes: number;
    heapUsedBytes: number;
    heapTotalBytes: number;
    externalBytes: number;
  };
  eventLoopDelayMs: {
    p50: number;
    p95: number;
    max: number;
  };
  http: {
    inFlight: number;
    totalRequests: number;
    status2xx: number;
    status4xx: number;
    status5xx: number;
    errorRatePercent: number;
    latencyMs: {
      sampleCount: number;
      p50: number;
      p95: number;
      p99: number;
      max: number;
    };
  };
  alerts: AlertDeliveryStats | null;
}

function roundMs(ms: number): number {
  if (!Number.isFinite(ms) || ms < 0) return 0;
  return Math.round(ms * 100) / 100;
}

function percentile(sorted: number[], pct: number): number {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return roundMs(sorted[idx]);
}

@Injectable()
export class MetricsService implements OnModuleInit, OnModuleDestroy {
  private readonly maxSamples = 2000;
  private readonly samples: number[] = [];
  private sampleCursor = 0;

  private inFlight = 0;
  private totalRequests = 0;
  private status2xx = 0;
  private status4xx = 0;
  private status5xx = 0;
  private maxLatencyMs = 0;
  private loopMonitor?: LoopDelayMonitor;

  onModuleInit(): void {
    try {
      this.loopMonitor = monitorEventLoopDelay({ resolution: 20 });
      this.loopMonitor.enable();
    } catch {
      this.loopMonitor = undefined;
    }
  }

  onModuleDestroy(): void {
    try {
      this.loopMonitor?.disable();
    } catch {}
  }

  requestStarted(): void {
    this.inFlight += 1;
  }

  requestFinished(statusCode: number, durationMs: number): void {
    this.inFlight = Math.max(0, this.inFlight - 1);
    this.totalRequests += 1;
    if (statusCode >= 500) this.status5xx += 1;
    else if (statusCode >= 400) this.status4xx += 1;
    else if (statusCode >= 200 && statusCode < 400) this.status2xx += 1;

    const clamped = roundMs(durationMs);
    if (clamped > this.maxLatencyMs) {
      this.maxLatencyMs = clamped;
    }
    if (this.samples.length < this.maxSamples) {
      this.samples.push(clamped);
    } else {
      this.samples[this.sampleCursor] = clamped;
      this.sampleCursor = (this.sampleCursor + 1) % this.maxSamples;
    }
  }

  getSnapshot(alertStats: AlertDeliveryStats | null = null): MetricsSnapshot {
    const mem = process.memoryUsage();
    const sorted = [...this.samples].sort((a, b) => a - b);
    const errorRatePercent =
      this.totalRequests > 0 ? Math.round(((this.status5xx / this.totalRequests) * 100) * 100) / 100 : 0;

    return {
      status: 'ok',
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
      eventLoopDelayMs: {
        p50: this.loopMonitor ? roundMs(this.loopMonitor.percentile(50) / 1e6) : 0,
        p95: this.loopMonitor ? roundMs(this.loopMonitor.percentile(95) / 1e6) : 0,
        max: this.loopMonitor ? roundMs(this.loopMonitor.max / 1e6) : 0,
      },
      http: {
        inFlight: this.inFlight,
        totalRequests: this.totalRequests,
        status2xx: this.status2xx,
        status4xx: this.status4xx,
        status5xx: this.status5xx,
        errorRatePercent,
        latencyMs: {
          sampleCount: sorted.length,
          p50: percentile(sorted, 50),
          p95: percentile(sorted, 95),
          p99: percentile(sorted, 99),
          max: this.maxLatencyMs,
        },
      },
      alerts: alertStats,
    };
  }

  formatPrometheus(alertStats: AlertDeliveryStats | null = null): string {
    const snap = this.getSnapshot(alertStats);
    const lines = [
      '# HELP docmatrix_http_requests_total Total HTTP API requests recorded since process start',
      '# TYPE docmatrix_http_requests_total counter',
      `docmatrix_http_requests_total ${snap.http.totalRequests}`,
      `docmatrix_http_requests_status_total{class="2xx_3xx"} ${snap.http.status2xx}`,
      `docmatrix_http_requests_status_total{class="4xx"} ${snap.http.status4xx}`,
      `docmatrix_http_requests_status_total{class="5xx"} ${snap.http.status5xx}`,
      '# HELP docmatrix_http_request_duration_ms HTTP request latency percentiles in milliseconds',
      '# TYPE docmatrix_http_request_duration_ms gauge',
      `docmatrix_http_request_duration_ms{quantile="0.50"} ${snap.http.latencyMs.p50}`,
      `docmatrix_http_request_duration_ms{quantile="0.95"} ${snap.http.latencyMs.p95}`,
      `docmatrix_http_request_duration_ms{quantile="0.99"} ${snap.http.latencyMs.p99}`,
      '# HELP docmatrix_process_resident_memory_bytes Resident set size in bytes',
      '# TYPE docmatrix_process_resident_memory_bytes gauge',
      `docmatrix_process_resident_memory_bytes ${snap.memory.rssBytes}`,
      '# HELP docmatrix_event_loop_delay_ms Event loop delay p95 in milliseconds',
      '# TYPE docmatrix_event_loop_delay_ms gauge',
      `docmatrix_event_loop_delay_ms{quantile="0.95"} ${snap.eventLoopDelayMs.p95}`,
    ];
    if (snap.alerts) {
      lines.push(
        `docmatrix_alerts_sent_total ${snap.alerts.sent}`,
        `docmatrix_alerts_failed_total ${snap.alerts.failed}`,
        `docmatrix_alerts_active_dependency_outages ${snap.alerts.activeDependencyOutages.length}`,
      );
    }
    return `${lines.join('\n')}\n`;
  }
}
