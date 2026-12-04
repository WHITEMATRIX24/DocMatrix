// Upload only a verified, encrypted recovery archive to a new object key.
// No bucket policy, retention setting or existing object is changed.
import {
  GetBucketEncryptionCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetObjectLockConfigurationCommand,
  GetPublicAccessBlockCommand,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  MAGIC_DB_LOGICAL,
  MAGIC_DB_PGDUMP,
  decryptEnvelope,
  sha256Hex,
  validateBackupKey,
} from './backup-lib.mjs';

export function resolveOffsiteBackupConfig(env = process.env) {
  const accessKeyId = env.BACKUP_AWS_ACCESS_KEY_ID?.trim() || '';
  const secretAccessKey = env.BACKUP_AWS_SECRET_ACCESS_KEY?.trim() || '';
  const bucket = env.BACKUP_S3_BUCKET?.trim() || '';
  const endpoint = env.BACKUP_ENDPOINT_URL?.trim() || undefined;
  const region = env.BACKUP_AWS_REGION?.trim() || 'ap-southeast-1';

  if (!accessKeyId || !secretAccessKey || !bucket) {
    throw new Error(
      'BACKUP_AWS_ACCESS_KEY_ID, BACKUP_AWS_SECRET_ACCESS_KEY, and BACKUP_S3_BUCKET must be configured for offsite backup verification.',
    );
  }
  if (env.AWS_ACCESS_KEY_ID?.trim() && accessKeyId === env.AWS_ACCESS_KEY_ID.trim()) {
    throw new Error('BACKUP_AWS_ACCESS_KEY_ID must be distinct from primary AWS_ACCESS_KEY_ID.');
  }
  if (env.S3_BUCKET?.trim() && bucket === env.S3_BUCKET.trim()) {
    throw new Error('BACKUP_S3_BUCKET must be distinct from primary S3_BUCKET.');
  }
  if (endpoint) {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== 'https:') {
      throw new Error('Offsite S3 endpoint (BACKUP_ENDPOINT_URL) must use HTTPS.');
    }
    if (parsed.username || parsed.password) {
      throw new Error('BACKUP_ENDPOINT_URL must not contain embedded credentials.');
    }
  }

  return { accessKeyId, secretAccessKey, bucket, endpoint, region };
}

async function runCli() {
  const proofPath = resolve(process.argv[2] || '');
  const privateRoot = resolve('.verification') + sep;
  if (!proofPath.startsWith(privateRoot) || !proofPath.endsWith(`${sep}proof.json`)) {
    throw new Error('Select a recovery proof inside .verification.');
  }
  const directory = dirname(proofPath);
  const proof = JSON.parse(await readFile(proofPath, 'utf8'));
  if (!proof.restoreVerified || !proof.migrationRehearsalVerified) {
    throw new Error('Recovery and migration rehearsal must both pass first.');
  }

  const archiveFileName = proof.archiveFile || 'database.dump.aesgcm';
  const data = await readFile(join(directory, archiveFileName));
  if (sha256Hex(data) !== proof.encryptedSha256) {
    throw new Error('Local archive checksum mismatch.');
  }

  const keyState = validateBackupKey(process.env, { allowEphemeralTestKey: false });
  const offsiteConfig = resolveOffsiteBackupConfig(process.env);

  const client = new S3Client({
    endpoint: offsiteConfig.endpoint,
    region: offsiteConfig.region,
    credentials: {
      accessKeyId: offsiteConfig.accessKeyId,
      secretAccessKey: offsiteConfig.secretAccessKey,
    },
    forcePathStyle: true,
    maxAttempts: 2,
  });
  const Bucket = offsiteConfig.bucket;
  const Key = `operations/backups/${proof.createdAt.replace(/[:.]/g, '-')}/${archiveFileName}`;

try {
  await client.send(
    new PutObjectCommand({
      Bucket,
      Key,
      Body: data,
      ContentType: 'application/octet-stream',
      Metadata: { sha256: proof.encryptedSha256, engine: proof.engine || 'pg_dump' },
    }),
  );
  const response = await client.send(new GetObjectCommand({ Bucket, Key }));
  const recovered = Buffer.from(await response.Body.transformToByteArray());
  if (sha256Hex(recovered) !== proof.encryptedSha256) {
    throw new Error('Offsite archive checksum mismatch.');
  }
  const { plaintext } = decryptEnvelope([MAGIC_DB_PGDUMP, MAGIC_DB_LOGICAL], recovered, keyState.key);
  if (sha256Hex(plaintext) !== proof.dumpSha256) {
    throw new Error('Offsite decryption integrity failed.');
  }

  proof.offsite = {
    verifiedAt: new Date().toISOString(),
    key: Key,
    keyFingerprint: keyState.keyFingerprint,
    escrowReferenceConfigured: keyState.escrowReferenceConfigured,
    encryptedRoundTripVerified: true,
    decryptedChecksumVerified: true,
  };

  try {
    const enc = await client.send(new GetBucketEncryptionCommand({ Bucket }));
    proof.offsite.bucketEncryption = Boolean(enc.ServerSideEncryptionConfiguration?.Rules?.length);
  } catch (error) {
    proof.offsite.bucketEncryption = `unverified (${error.name})`;
  }
  try {
    const pub = await client.send(new GetPublicAccessBlockCommand({ Bucket }));
    proof.offsite.publicAccessBlocked =
      Object.values(pub.PublicAccessBlockConfiguration || {}).length === 4 &&
      Object.values(pub.PublicAccessBlockConfiguration || {}).every(Boolean);
  } catch (error) {
    proof.offsite.publicAccessBlocked = `unverified (${error.name})`;
  }
  try {
    const versioning = await client.send(new GetBucketVersioningCommand({ Bucket }));
    proof.offsite.bucketVersioning = versioning.Status || 'not enabled';
  } catch (error) {
    proof.offsite.bucketVersioning = `unverified (${error.name})`;
  }
  try {
    const lock = await client.send(new GetObjectLockConfigurationCommand({ Bucket }));
    proof.offsite.objectLock = lock.ObjectLockConfiguration?.ObjectLockEnabled || 'not enabled';
  } catch (error) {
    proof.offsite.objectLock = `unverified (${error.name})`;
  }

  await writeFile(proofPath, JSON.stringify(proof, null, 2));
  console.log('Offsite encrypted backup round-trip and decrypted checksum verified.');
  console.log(
    `Bucket controls -> encryption=${proof.offsite.bucketEncryption}, publicBlocked=${proof.offsite.publicAccessBlocked}, versioning=${proof.offsite.bucketVersioning}, objectLock=${proof.offsite.objectLock}.`,
  );
} catch (error) {
  console.error(`Offsite backup verification failed (${error.name || 'Error'}); no existing objects were changed.`);
  process.exitCode = 1;
} finally {
  client.destroy();
}
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await runCli();
}
