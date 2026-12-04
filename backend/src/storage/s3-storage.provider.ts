import { Injectable, Logger } from '@nestjs/common';
import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
  HeadBucketCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Readable } from 'stream';
import { inspectCloudLeastPrivilege } from '../common/config/cloud-privilege.config.js';
import {
  StorageProvider,
  UploadOptions,
  UploadResult,
  DownloadResult,
} from './storage.interface.js';
import { sanitizeEndpointForDisplay, sanitizeSecretString } from '../common/security/log-sanitizer.js';

@Injectable()
export class S3StorageProvider implements StorageProvider {
  readonly providerName = 's3' as const;
  private readonly logger = new Logger(S3StorageProvider.name);
  private client: S3Client | null = null;
  private bucket: string;

  constructor() {
    const endpoint = process.env.AWS_ENDPOINT_URL_S3;
    const accessKeyId = process.env.AWS_ACCESS_KEY_ID;
    const secretAccessKey = process.env.AWS_SECRET_ACCESS_KEY;
    const region = process.env.AWS_REGION || 'ap-southeast-1';
    this.bucket = process.env.S3_BUCKET || 'uploads';

    if (endpoint) {
      const parsed = new URL(endpoint);
      if (parsed.username || parsed.password) {
        throw new Error('AWS_ENDPOINT_URL_S3 must not contain embedded URL credentials.');
      }
      if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
        throw new Error('Production S3 requires an explicit bucket and HTTPS endpoint.');
      }
    }
    if (process.env.NODE_ENV === 'production' && !process.env.S3_BUCKET) {
      throw new Error('Production S3 requires an explicit bucket and HTTPS endpoint.');
    }
    const cloudPrivilege = inspectCloudLeastPrivilege(process.env);
    if (!cloudPrivilege.noPublicBucketOverride || !cloudPrivilege.environmentScopedBuckets) {
      throw new Error(
        `S3 storage least-privilege configuration error: ${cloudPrivilege.issues.join(' | ')}`,
      );
    }
    if (accessKeyId && secretAccessKey) {
      this.client = new S3Client({
        endpoint: endpoint || undefined,
        region,
        credentials: {
          accessKeyId,
          secretAccessKey,
        },
        forcePathStyle: true,
        maxAttempts: 2,
      });
      this.logger.log(
        `S3StorageProvider initialized (Bucket: ${this.bucket}, Endpoint: ${endpoint ? sanitizeEndpointForDisplay(endpoint) : 'AWS Standard'})`,
      );
    } else {
      this.logger.warn('S3StorageProvider: Missing AWS credentials. Cloud storage disabled.');
    }
  }

  isAvailable(): boolean {
    return this.client !== null && Boolean(this.bucket);
  }

  async checkHealth(timeoutMs = 2500): Promise<{
    status: 'up' | 'down' | 'skipped';
    latencyMs: number;
    encryption: string;
    error?: string;
  }> {
    const started = performance.now();
    const encryption = process.env.S3_ENCRYPTION === 'aws:kms' ? 'aws:kms' : 'AES256';
    if (!this.client) {
      return {
        status: 'skipped',
        latencyMs: Math.round(performance.now() - started),
        encryption,
      };
    }

    try {
      await this.client.send(
        new HeadBucketCommand({ Bucket: this.bucket }),
        { abortSignal: AbortSignal.timeout(timeoutMs) },
      );
      return {
        status: 'up',
        latencyMs: Math.round(performance.now() - started),
        encryption,
      };
    } catch (err: any) {
      return {
        status: 'down',
        latencyMs: Math.round(performance.now() - started),
        encryption,
        error: sanitizeSecretString(err?.message || err?.name || 'S3 HeadBucket failed'),
      };
    }
  }

  async upload(options: UploadOptions): Promise<UploadResult> {
    if (!this.client) {
      throw new Error('S3 client is not configured.');
    }

    const command = new PutObjectCommand({
      Bucket: this.bucket,
      Key: options.key,
      Body: options.buffer,
      ContentType: options.mimeType,
      Metadata: options.metadata,
      ServerSideEncryption: process.env.S3_ENCRYPTION === 'aws:kms' ? 'aws:kms' : 'AES256',
      ...(process.env.S3_KMS_KEY_ID ? { SSEKMSKeyId: process.env.S3_KMS_KEY_ID } : {}),
    });

    const response = await this.client.send(command);

    return {
      key: options.key,
      size: options.buffer.length,
      eTag: response.ETag,
      provider: 's3',
    };
  }

  async getBuffer(key: string): Promise<DownloadResult> {
    if (!this.client) {
      throw new Error('S3 client is not configured.');
    }

    const command = new GetObjectCommand({
      Bucket: this.bucket,
      Key: key,
    });

    const response = await this.client.send(command);
    if (!response.Body) {
      throw new Error(`S3 object ${key} returned empty body.`);
    }

    // Convert response stream to buffer
    const chunks: Buffer[] = [];
    const stream = response.Body as Readable;
    for await (const chunk of stream) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    const buffer = Buffer.concat(chunks);

    return {
      buffer,
      mimeType: response.ContentType || 'application/octet-stream',
      contentLength: response.ContentLength || buffer.length,
    };
  }

  async delete(key: string): Promise<void> {
    if (!this.client) {
      return;
    }

    try {
      const command = new DeleteObjectCommand({
        Bucket: this.bucket,
        Key: key,
      });
      await this.client.send(command);
    } catch (err: any) {
      this.logger.error(`Failed to delete S3 object: ${key}`, sanitizeSecretString(err?.message || ''));
    }
  }

  async getSignedDownloadUrl(
    key: string,
    filename?: string,
    expiresInSeconds?: number,
  ): Promise<string | null> {
    if (!this.client) {
      return null;
    }

    const configuredDefault = Number(process.env.S3_SIGNED_URL_TTL_SECONDS || '900');
    const requestedTtl = expiresInSeconds ?? (Number.isFinite(configuredDefault) ? configuredDefault : 900);
    const boundedTtl = Math.max(60, Math.min(3600, Math.round(requestedTtl)));

    try {
      const disposition = filename
        ? `attachment; filename="${encodeURIComponent(filename)}"`
        : undefined;

      const command = new GetObjectCommand({
        Bucket: this.bucket,
        Key: key,
        ResponseContentDisposition: disposition,
      });

      return await getSignedUrl(this.client, command, { expiresIn: boundedTtl });
    } catch (err: any) {
      this.logger.error(`Failed generating signed URL for ${key}:`, sanitizeSecretString(err?.message || ''));
      return null;
    }
  }
}

