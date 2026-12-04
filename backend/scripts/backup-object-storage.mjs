// Encrypted AES-256-GCM object storage backup, offsite verification, and restoration.
// Clinical objects are encrypted individually with fresh IVs before local/offsite archival.
import {
  GetBucketEncryptionCommand,
  GetBucketVersioningCommand,
  GetObjectCommand,
  GetPublicAccessBlockCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import {
  MAGIC_OBJ_BLOB,
  buildPgClientConfig,
  decryptEnvelope,
  encryptEnvelope,
  sanitizeSecretText,
  sendRecoveryAlert,
  sha256Hex,
  validateBackupKey,
} from './backup-lib.mjs';
import { prepareScriptEnvironment } from './env-runtime.mjs';

const args = process.argv.slice(2);
const mode = ['backup', 'restore'].includes(args[0]) ? args[0] : 'backup';
const hasFlag = (flag) => args.includes(flag);
const argValue = (prefix) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
};

const allowEphemeralTestKey = hasFlag('--ephemeral-test-key');
const uploadOffsite = hasFlag('--upload-offsite');
const confirmTargetOverwrite = hasFlag('--confirm-target-overwrite');
const verifyDbLinks = hasFlag('--verify-db-links');
const workspace = resolve('..');

async function walkLocalFiles(rootDir, currentDir = rootDir, list = []) {
  let entries = [];
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return list;
  }
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await walkLocalFiles(rootDir, full, list);
    } else if (entry.isFile()) {
      const relKey = relative(rootDir, full).replaceAll('\\', '/');
      list.push({ key: relKey, fullPath: full });
    }
  }
  return list;
}

function createS3ClientFromConfig({ endpoint, region, accessKeyId, secretAccessKey }) {
  if (endpoint) {
    const parsed = new URL(endpoint);
    if (parsed.username || parsed.password) {
      throw new Error('S3 endpoint URL cannot embed credentials.');
    }
    if (process.env.NODE_ENV === 'production' && parsed.protocol !== 'https:') {
      throw new Error('Production S3 endpoint must use HTTPS.');
    }
  }
  return new S3Client({
    endpoint: endpoint || undefined,
    region: region || 'ap-southeast-1',
    credentials: { accessKeyId, secretAccessKey },
    forcePathStyle: true,
    maxAttempts: 2,
  });
}

function buildBackupS3Config() {
  const keyId = process.env.BACKUP_AWS_ACCESS_KEY_ID?.trim();
  const secret = process.env.BACKUP_AWS_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.BACKUP_S3_BUCKET?.trim();
  if (!keyId || !secret || !bucket) {
    throw new Error('Offsite object backup requires BACKUP_AWS_ACCESS_KEY_ID, BACKUP_AWS_SECRET_ACCESS_KEY, and BACKUP_S3_BUCKET.');
  }
  if (process.env.AWS_ACCESS_KEY_ID?.trim() && keyId === process.env.AWS_ACCESS_KEY_ID.trim()) {
    throw new Error('Use a dedicated backup IAM identity distinct from AWS_ACCESS_KEY_ID.');
  }
  if (process.env.S3_BUCKET?.trim() && bucket === process.env.S3_BUCKET.trim()) {
    throw new Error('BACKUP_S3_BUCKET must differ from the primary application S3_BUCKET.');
  }
  const endpoint = process.env.BACKUP_ENDPOINT_URL?.trim();
  if (endpoint && new URL(endpoint).protocol !== 'https:') {
    throw new Error('Offsite BACKUP_ENDPOINT_URL must use HTTPS.');
  }
  return {
    client: createS3ClientFromConfig({
      endpoint,
      region: process.env.BACKUP_AWS_REGION || process.env.AWS_REGION,
      accessKeyId: keyId,
      secretAccessKey: secret,
    }),
    bucket,
  };
}

async function runBackup() {
  const keyState = validateBackupKey(process.env, { allowEphemeralTestKey });
  const requestedSource = argValue('--source=') || 'auto';
  const sourceDir = resolve(argValue('--source-dir=') || join(process.cwd(), 'storage', 'documents'));
  const timestampSlug = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = resolve(argValue('--output-dir=') || join('.verification', `objects-${timestampSlug}`));
  if (!outDir.startsWith(workspace + sep)) {
    throw new Error('Unsafe object backup directory outside workspace.');
  }
  await mkdir(join(outDir, 'blobs'), { recursive: true, mode: 0o700 });

  const hasS3Creds = Boolean(
    process.env.AWS_ACCESS_KEY_ID?.trim() &&
      process.env.AWS_SECRET_ACCESS_KEY?.trim() &&
      process.env.S3_BUCKET?.trim(),
  );
  const sourceEngine = requestedSource === 'auto' ? (hasS3Creds ? 's3' : 'local') : requestedSource;

  let sourceClient = null;
  let backupClient = null;

  const proof = {
    mode: 'backup',
    createdAt: new Date().toISOString(),
    sourceEngine,
    outputDir: outDir,
    keyEscrow: {
      keyFingerprint: keyState.keyFingerprint,
      ephemeralTestKey: keyState.ephemeral,
      escrowReferenceConfigured: keyState.escrowReferenceConfigured,
    },
    objectCount: 0,
    totalPlaintextBytes: 0,
    totalEncryptedBytes: 0,
    manifestSha256: null,
    dbLinkageCheck: null,
    offsite: null,
  };

  try {
    const items = [];
    if (sourceEngine === 's3') {
      if (!hasS3Creds) throw new Error('S3 source selected without S3_BUCKET / AWS credentials.');
      sourceClient = createS3ClientFromConfig({
        endpoint: process.env.AWS_ENDPOINT_URL_S3,
        region: process.env.AWS_REGION,
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      });
      const Bucket = process.env.S3_BUCKET;
      let ContinuationToken;
      do {
        const listed = await sourceClient.send(
          new ListObjectsV2Command({ Bucket, ContinuationToken }),
        );
        for (const obj of listed.Contents || []) {
          if (!obj.Key || obj.Key.startsWith('operations/verification/')) continue;
          const got = await sourceClient.send(new GetObjectCommand({ Bucket, Key: obj.Key }));
          const body = Buffer.from(await got.Body.transformToByteArray());
          items.push({
            key: obj.Key,
            contentType: got.ContentType || 'application/octet-stream',
            body,
          });
        }
        ContinuationToken = listed.IsTruncated ? listed.NextContinuationToken : undefined;
      } while (ContinuationToken);
    } else {
      const files = await walkLocalFiles(sourceDir);
      for (const file of files) {
        const body = await readFile(file.fullPath);
        const info = await stat(file.fullPath);
        if (!info.isFile()) continue;
        items.push({
          key: file.key,
          contentType: 'application/octet-stream',
          body,
        });
      }
    }

    const manifestEntries = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const plainSha = sha256Hex(item.body);
      const encryptedBlob = encryptEnvelope(MAGIC_OBJ_BLOB, item.body, keyState.key);
      const encName = `${String(i + 1).padStart(6, '0')}-${sha256Hex(Buffer.from(item.key)).slice(0, 16)}.bin.aesgcm`;
      await writeFile(join(outDir, 'blobs', encName), encryptedBlob, { mode: 0o600 });

      proof.objectCount += 1;
      proof.totalPlaintextBytes += item.body.length;
      proof.totalEncryptedBytes += encryptedBlob.length;

      manifestEntries.push({
        key: item.key,
        contentType: item.contentType,
        sizeBytes: item.body.length,
        plaintextSha256: plainSha,
        blobFile: encName,
        encryptedSha256: sha256Hex(encryptedBlob),
      });
    }

    const manifestPlain = Buffer.from(
      JSON.stringify({
        format: 'docmatrix-object-backup-manifest-v1',
        createdAt: proof.createdAt,
        sourceEngine,
        objectCount: manifestEntries.length,
        entries: manifestEntries,
      }),
      'utf8',
    );
    const encryptedManifest = encryptEnvelope(MAGIC_OBJ_BLOB, manifestPlain, keyState.key);
    await writeFile(join(outDir, 'manifest.json.aesgcm'), encryptedManifest, { mode: 0o600 });
    proof.manifestSha256 = sha256Hex(encryptedManifest);

    if (verifyDbLinks && process.env.DATABASE_URL?.trim()) {
      const pgCfg = await buildPgClientConfig(process.env.DATABASE_URL, outDir);
      const db = new Client({
        host: pgCfg.host,
        port: pgCfg.port,
        user: pgCfg.user,
        password: pgCfg.password,
        database: pgCfg.database,
        ssl: pgCfg.ssl,
      });
      await db.connect();
      try {
        const res = await db.query(
          'SELECT "fileKey" FROM "PatientDocument" WHERE "archivedAt" IS NULL',
        );
        const backedUpSet = new Set(manifestEntries.map((e) => e.key));
        const missingKeys = [];
        for (const row of res.rows) {
          if (!backedUpSet.has(row.fileKey)) missingKeys.push(row.fileKey);
        }
        proof.dbLinkageCheck = {
          activeDocumentRecords: res.rows.length,
          missingInObjectBackupCount: missingKeys.length,
        };
        if (missingKeys.length > 0) {
          throw new Error(`Object backup missed ${missingKeys.length} active PatientDocument fileKey(s).`);
        }
      } finally {
        await db.end().catch(() => {});
      }
    }

    if (uploadOffsite) {
      const { client, bucket } = buildBackupS3Config();
      backupClient = client;
      const prefix = `operations/backups/${timestampSlug}/objects`;

      for (const entry of manifestEntries) {
        const blobData = await readFile(join(outDir, 'blobs', entry.blobFile));
        const blobKey = `${prefix}/blobs/${entry.blobFile}`;
        await backupClient.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: blobKey,
            Body: blobData,
            ContentType: 'application/octet-stream',
            Metadata: { sha256: entry.encryptedSha256 },
          }),
        );
      }

      const manifestKey = `${prefix}/manifest.json.aesgcm`;
      await backupClient.send(
        new PutObjectCommand({
          Bucket: bucket,
          Key: manifestKey,
          Body: encryptedManifest,
          ContentType: 'application/octet-stream',
          Metadata: { sha256: proof.manifestSha256 },
        }),
      );

      // Verify remote round-trip decrypt on manifest and sample/all blobs.
      const fetchedManifest = await backupClient.send(
        new GetObjectCommand({ Bucket: bucket, Key: manifestKey }),
      );
      const remoteManifestBuf = Buffer.from(await fetchedManifest.Body.transformToByteArray());
      if (sha256Hex(remoteManifestBuf) !== proof.manifestSha256) {
        throw new Error('Offsite object manifest checksum mismatch.');
      }
      const { plaintext: decryptedManifestBuf } = decryptEnvelope(
        [MAGIC_OBJ_BLOB],
        remoteManifestBuf,
        keyState.key,
      );
      const remoteManifest = JSON.parse(decryptedManifestBuf.toString('utf8'));
      for (const entry of remoteManifest.entries) {
        const fetchedBlob = await backupClient.send(
          new GetObjectCommand({ Bucket: bucket, Key: `${prefix}/blobs/${entry.blobFile}` }),
        );
        const remoteBlobBuf = Buffer.from(await fetchedBlob.Body.transformToByteArray());
        if (sha256Hex(remoteBlobBuf) !== entry.encryptedSha256) {
          throw new Error(`Offsite object blob checksum mismatch for ${entry.blobFile}`);
        }
        const { plaintext } = decryptEnvelope([MAGIC_OBJ_BLOB], remoteBlobBuf, keyState.key);
        if (sha256Hex(plaintext) !== entry.plaintextSha256) {
          throw new Error(`Offsite object plaintext digest mismatch for ${entry.blobFile}`);
        }
      }

      let bucketControls = {};
      try {
        const enc = await backupClient.send(new GetBucketEncryptionCommand({ Bucket: bucket }));
        const pub = await backupClient.send(new GetPublicAccessBlockCommand({ Bucket: bucket }));
        const ver = await backupClient.send(new GetBucketVersioningCommand({ Bucket: bucket }));
        bucketControls = {
          defaultEncryption: Boolean(enc.ServerSideEncryptionConfiguration?.Rules?.length),
          publicAccessBlocked: Object.values(pub.PublicAccessBlockConfiguration || {}).every(Boolean),
          versioning: ver.Status || 'not enabled',
        };
      } catch (err) {
        bucketControls = { status: `unverified (${err?.name || 'Error'})` };
      }

      proof.offsite = {
        verifiedAt: new Date().toISOString(),
        prefix,
        manifestKey,
        encryptedRoundTripVerified: true,
        bucketControls,
      };
    }

    await writeFile(join(outDir, 'proof.json'), JSON.stringify(proof, null, 2));
    console.log(JSON.stringify(proof, null, 2));
  } catch (err) {
    const safeMsg = sanitizeSecretText(err?.message || 'Object backup failed');
    proof.failure = safeMsg;
    await writeFile(join(outDir, 'proof.json'), JSON.stringify(proof, null, 2)).catch(() => {});
    console.error(safeMsg);
    await sendRecoveryAlert({
      rule: 'BACKUP_VERIFICATION_FAILED',
      severity: 'critical',
      title: 'Encrypted object storage backup failed',
      summary: safeMsg,
      metadata: { sourceEngine, outDir },
    });
    process.exitCode = 1;
  } finally {
    sourceClient?.destroy();
    backupClient?.destroy();
  }
}

async function runRestore() {
  const keyState = validateBackupKey(process.env, { allowEphemeralTestKey: false });
  const archiveDir = argValue('--archive-dir=');
  const s3Prefix = argValue('--s3-prefix=');
  const targetDir = argValue('--target-dir=');
  const targetBucket = argValue('--target-bucket=');

  if (!archiveDir && !s3Prefix) {
    throw new Error('Restore requires --archive-dir=<dir> or --s3-prefix=<offsite_prefix>.');
  }
  if (!targetDir && !targetBucket) {
    throw new Error('Restore requires --target-dir=<disposable_dir> or --target-bucket=<bucket>.');
  }
  if (targetBucket && !confirmTargetOverwrite) {
    throw new Error('Bucket restore requires explicit --confirm-target-overwrite confirmation.');
  }

  let backupClient = null;
  let targetS3Client = null;

  try {
    let manifestBuf;
    const readBlob = async (blobFile) => {
      if (s3Prefix) {
        const fetched = await backupClient.send(
          new GetObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: `${s3Prefix}/blobs/${blobFile}` }),
        );
        return Buffer.from(await fetched.Body.transformToByteArray());
      }
      return readFile(join(resolve(archiveDir), 'blobs', blobFile));
    };

    if (s3Prefix) {
      const cfg = buildBackupS3Config();
      backupClient = cfg.client;
      const got = await backupClient.send(
        new GetObjectCommand({ Bucket: cfg.bucket, Key: `${s3Prefix}/manifest.json.aesgcm` }),
      );
      manifestBuf = Buffer.from(await got.Body.transformToByteArray());
    } else {
      manifestBuf = await readFile(join(resolve(archiveDir), 'manifest.json.aesgcm'));
    }

    const { plaintext: manifestPlain } = decryptEnvelope([MAGIC_OBJ_BLOB], manifestBuf, keyState.key);
    const manifest = JSON.parse(manifestPlain.toString('utf8'));
    if (manifest.format !== 'docmatrix-object-backup-manifest-v1' || !Array.isArray(manifest.entries)) {
      throw new Error('Unrecognized object backup manifest format.');
    }

    if (targetBucket) {
      targetS3Client = createS3ClientFromConfig({
        endpoint: process.env.AWS_ENDPOINT_URL_S3,
        region: process.env.AWS_REGION,
        accessKeyId: process.env.AWS_ACCESS_KEY_ID,
        secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY,
      });
    }

    const resolvedTargetDir = targetDir ? resolve(targetDir) : null;
    if (resolvedTargetDir) {
      await mkdir(resolvedTargetDir, { recursive: true, mode: 0o700 });
    }

    let restoredObjects = 0;
    let totalBytes = 0;
    for (const entry of manifest.entries) {
      const encBlob = await readBlob(entry.blobFile);
      if (sha256Hex(encBlob) !== entry.encryptedSha256) {
        throw new Error(`Encrypted object checksum mismatch for ${entry.blobFile}`);
      }
      const { plaintext } = decryptEnvelope([MAGIC_OBJ_BLOB], encBlob, keyState.key);
      if (sha256Hex(plaintext) !== entry.plaintextSha256) {
        throw new Error(`Restored plaintext checksum mismatch for ${entry.key}`);
      }

      if (resolvedTargetDir) {
        const normalizedRel = entry.key.replace(/^[/\\]+/, '');
        const destPath = resolve(resolvedTargetDir, normalizedRel);
        if (!destPath.startsWith(resolvedTargetDir + sep)) {
          throw new Error(`Unsafe restore object key blocked: ${entry.key}`);
        }
        await mkdir(dirname(destPath), { recursive: true });
        await writeFile(destPath, plaintext);
      }
      if (targetS3Client) {
        await targetS3Client.send(
          new PutObjectCommand({
            Bucket: targetBucket,
            Key: entry.key,
            Body: plaintext,
            ContentType: entry.contentType || 'application/octet-stream',
            ServerSideEncryption: process.env.S3_ENCRYPTION === 'aws:kms' ? 'aws:kms' : 'AES256',
            ...(process.env.S3_KMS_KEY_ID ? { SSEKMSKeyId: process.env.S3_KMS_KEY_ID } : {}),
          }),
        );
      }
      restoredObjects += 1;
      totalBytes += plaintext.length;
    }

    const restoreProof = {
      mode: 'restore',
      restoredAt: new Date().toISOString(),
      restoredObjects,
      totalBytes,
      sourceEngine: manifest.sourceEngine,
      target: resolvedTargetDir || targetBucket,
      verifiedChecksums: true,
    };
    if (resolvedTargetDir) {
      await writeFile(join(resolvedTargetDir, '.restore-proof.json'), JSON.stringify(restoreProof, null, 2));
    }
    console.log(JSON.stringify(restoreProof, null, 2));
  } catch (err) {
    const safeMsg = sanitizeSecretText(err?.message || 'Object restore failed');
    console.error(safeMsg);
    process.exitCode = 1;
  } finally {
    backupClient?.destroy();
    targetS3Client?.destroy();
  }
}

await prepareScriptEnvironment({
  requireDbUrl: mode === 'backup' && verifyDbLinks,
  logTarget: mode === 'backup' && verifyDbLinks,
});

if (mode === 'restore') {
  await runRestore();
} else {
  await runBackup();
}
