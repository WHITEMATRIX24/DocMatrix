import { Logger } from '@nestjs/common';
import { Redis } from 'ioredis';
import { RateLimitStore, CounterResult } from './rate-limit-store.interface.js';
import { sanitizeSecretString } from '../security/log-sanitizer.js';

export interface RedisHealthResult {
  status: 'up' | 'down';
  latencyMs: number;
  error?: string;
}

export class RedisRateLimitStore implements RateLimitStore {
  readonly name = 'redis';
  private readonly logger = new Logger(RedisRateLimitStore.name);
  private client: Redis | null = null;
  private connected = false;
  private lastError?: string;

  // Lua script for atomic increment with conditional expire
  private readonly INCR_SCRIPT = `
    local current = redis.call('INCR', KEYS[1])
    if current == 1 then
      redis.call('EXPIRE', KEYS[1], ARGV[1])
    end
    local ttl = redis.call('TTL', KEYS[1])
    return {current, ttl}
  `;

  constructor(
    private readonly redisUrl: string,
    private readonly onStateChange?: (healthy: boolean, reason?: string) => void,
  ) {
    try {
      this.client = new Redis(this.redisUrl, {
        maxRetriesPerRequest: 2,
        connectTimeout: 5000,
        enableReadyCheck: true,
        lazyConnect: false,
        retryStrategy: (times) => {
          // Never return null permanently: continue bounded exponential backoff
          // so temporary Redis restarts/network blips recover automatically.
          const delayMs = Math.min(times * 500, 15000);
          if (times === 1 || times % 5 === 0) {
            this.logger.warn(`Redis reconnect scheduled in ${delayMs}ms (attempt ${times}).`);
          }
          return delayMs;
        },
      });

      this.client.on('ready', () => {
        const recovered = !this.connected;
        this.connected = true;
        this.lastError = undefined;
        this.logger.log('Connected to shared Redis rate-limiting store.');
        if (recovered) {
          this.onStateChange?.(true);
        }
      });

      this.client.on('error', (err) => {
        const safeMsg = sanitizeSecretString(err?.message || 'Redis connection error');
        const wasConnected = this.connected;
        this.connected = false;
        this.lastError = safeMsg;
        this.logger.error(`Redis rate-limit store error: ${safeMsg}`);
        if (wasConnected || !this.lastError) {
          this.onStateChange?.(false, safeMsg);
        } else {
          this.onStateChange?.(false, safeMsg);
        }
      });

      this.client.on('close', () => {
        if (this.connected) {
          this.connected = false;
          this.onStateChange?.(false, this.lastError || 'Redis connection closed');
        }
      });

      this.client.on('end', () => {
        if (this.connected) {
          this.connected = false;
          this.onStateChange?.(false, this.lastError || 'Redis connection ended');
        }
      });
    } catch (err: any) {
      const safeMsg = sanitizeSecretString(err?.message || 'Failed to initialize Redis client');
      this.logger.error(`Failed to initialize Redis client: ${safeMsg}`);
      this.connected = false;
      this.lastError = safeMsg;
      this.onStateChange?.(false, safeMsg);
    }
  }

  isAvailable(): boolean {
    return this.connected && this.client !== null && this.client.status === 'ready';
  }

  getLastError(): string | undefined {
    return this.lastError;
  }

  async ping(timeoutMs = 1500): Promise<RedisHealthResult> {
    const started = performance.now();
    if (!this.client) {
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - started),
        error: this.lastError || 'Redis client is not initialized.',
      };
    }

    if (this.client.status !== 'ready') {
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - started),
        error: this.lastError || `Redis client status is ${this.client.status}.`,
      };
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const pong = await Promise.race([
        this.client.ping(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Redis PING timed out')), timeoutMs);
        }),
      ]);
      if (pong !== 'PONG') {
        return {
          status: 'down',
          latencyMs: Math.round(performance.now() - started),
          error: `Unexpected Redis PING response: ${String(pong)}`,
        };
      }
      this.connected = true;
      this.lastError = undefined;
      return {
        status: 'up',
        latencyMs: Math.round(performance.now() - started),
      };
    } catch (err: any) {
      const safeErr = sanitizeSecretString(err?.message || 'Redis PING failed');
      this.lastError = safeErr;
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - started),
        error: safeErr,
      };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async increment(key: string, ttlSeconds: number): Promise<CounterResult> {
    if (!this.client) {
      throw new Error('Redis client is not initialized');
    }

    try {
      // Execute atomic Lua script
      const res = (await this.client.eval(
        this.INCR_SCRIPT,
        1,
        key,
        String(ttlSeconds),
      )) as [number, number];

      const count = Number(res[0]);
      let ttl = Number(res[1]);
      if (ttl < 0) ttl = ttlSeconds;

      return { count, ttlRemainingSeconds: ttl };
    } catch (err: any) {
      const safeMsg = sanitizeSecretString(err?.message || 'Redis increment failed');
      this.logger.error(`Redis increment failed for key ${key}: ${safeMsg}`);
      throw new Error(safeMsg);
    }
  }

  async get(key: string): Promise<CounterResult | null> {
    if (!this.client || !this.isAvailable()) {
      throw new Error(this.lastError || 'Redis store unavailable.');
    }
    try {
      const pipeline = this.client.pipeline();
      pipeline.get(key);
      pipeline.ttl(key);
      const results = await pipeline.exec();

      if (!results || !results[0]) {
        throw new Error('Redis pipeline returned no results.');
      }
      if (results[0][0]) {
        throw results[0][0];
      }
      if (results[1]?.[0]) {
        throw results[1][0];
      }

      if (results[0][1] === null || results[0][1] === undefined) {
        return null;
      }

      const rawCount = results[0][1];
      const count = typeof rawCount === 'number' ? rawCount : parseInt(typeof rawCount === 'string' ? rawCount : '', 10);
      const ttl = Number(results[1]?.[1] ?? -1);

      if (isNaN(count)) return null;

      return {
        count,
        ttlRemainingSeconds: ttl > 0 ? ttl : 0,
      };
    } catch (err: any) {
      const safeMsg = sanitizeSecretString(err?.message || 'Redis get failed');
      this.logger.error(`Redis get failed for key ${key}: ${safeMsg}`);
      throw new Error(safeMsg);
    }
  }

  async set(key: string, value: string | number, ttlSeconds: number): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.set(key, String(value), 'EX', ttlSeconds);
    } catch (err: any) {
      this.logger.error(`Redis set failed for key ${key}: ${sanitizeSecretString(err?.message || 'error')}`);
    }
  }

  async delete(key: string): Promise<void> {
    if (!this.client) return;
    try {
      await this.client.del(key);
    } catch (err: any) {
      this.logger.error(`Redis del failed for key ${key}: ${sanitizeSecretString(err?.message || 'error')}`);
    }
  }

  async destroy(): Promise<void> {
    if (this.client) {
      try {
        await this.client.quit();
      } catch {
        this.client.disconnect();
      }
      this.client = null;
      this.connected = false;
    }
  }
}
