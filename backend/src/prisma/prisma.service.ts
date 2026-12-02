import { Injectable, OnModuleInit, OnModuleDestroy, Logger, Optional, Inject } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { AlertingService } from '../common/services/alerting.service.js';
import { parseDatabaseConfig } from '../common/config/production-security.config.js';
import { sanitizeSecretString } from '../common/security/log-sanitizer.js';

export interface DatabaseHealthResult {
  status: 'up' | 'down';
  latencyMs: number;
  sslMode: string | null;
  connectionLimit: number | null;
  poolTimeoutSeconds: number | null;
  connectTimeoutSeconds: number | null;
  error?: string;
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(PrismaService.name);

  constructor(@Optional() @Inject(AlertingService) private readonly alerting?: AlertingService) {
    super();
  }

  async onModuleInit() {
    const maxRetries = 5;
    const retryDelayMs = 2500;

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      try {
        await this.$connect();
        this.logger.log('Successfully connected to the database.');
        return;
      } catch (err: any) {
        const safeErr = sanitizeSecretString(err?.message || 'connection error');
        this.logger.warn(
          `Database connection attempt ${attempt}/${maxRetries} failed (${safeErr}). Waking up cloud database...`,
        );
        if (attempt === maxRetries) {
          this.logger.error('Could not connect to database after maximum retries.');
          this.alerting?.notifyDependencyState('database', false, safeErr);
          throw err;
        }
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
      }
    }
  }

  async checkHealth(timeoutMs = 2000): Promise<DatabaseHealthResult> {
    const started = performance.now();
    const pool = parseDatabaseConfig(process.env.DATABASE_URL);
    let timer: ReturnType<typeof setTimeout> | undefined;

    try {
      await Promise.race([
        this.$queryRaw`SELECT 1`,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Database health check timed out')), timeoutMs);
        }),
      ]);
      this.alerting?.notifyDependencyState('database', true);
      return {
        status: 'up',
        latencyMs: Math.round(performance.now() - started),
        sslMode: pool.sslMode,
        connectionLimit: pool.connectionLimit,
        poolTimeoutSeconds: pool.poolTimeoutSeconds,
        connectTimeoutSeconds: pool.connectTimeoutSeconds,
      };
    } catch (err: any) {
      const safeError = sanitizeSecretString(err?.message || 'Database ping failed');
      this.alerting?.notifyDependencyState('database', false, safeError);
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - started),
        sslMode: pool.sslMode,
        connectionLimit: pool.connectionLimit,
        poolTimeoutSeconds: pool.poolTimeoutSeconds,
        connectTimeoutSeconds: pool.connectTimeoutSeconds,
        error: safeError,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
