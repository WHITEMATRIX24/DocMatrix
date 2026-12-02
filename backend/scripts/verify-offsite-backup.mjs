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
import {
  MAGIC_DB_LOGICAL,
  MAGIC_DB_PGDUMP,
  decryptEnvelope,
  sha256Hex,
  validateBackupKey,
} from './backup-lib.mjs';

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
if (process.env.AWS_ENDPOINT_URL_S3 && new URL(process.env.AWS_ENDPOINT_URL_S3).protocol !== 'https:') {
  throw new Error('Offsite S3 endpoint must use HTTPS.');
}

const client = new S3Client({
  endpoint: process.env.AWS_ENDPOINT_URL_S3 || undefined,
  region: process.env.AWS_REGION || 'ap-southeast-1',
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID || '',
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY || '',
  },
  forcePathStyle: true,
  maxAttempts: 2,
});
const Bucket = process.env.S3_BUCKET || 'uploads';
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
