// Reads source documents; writes only new encrypted objects to a separate backup bucket.
import { S3Client, GetObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { createHash, createCipheriv, createDecipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
const required = ['DATABASE_URL', 'S3_BUCKET', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'BACKUP_S3_BUCKET', 'BACKUP_AWS_ACCESS_KEY_ID', 'BACKUP_AWS_SECRET_ACCESS_KEY', 'BACKUP_ENCRYPTION_KEY'];
if (required.some(key => !process.env[key])) throw new Error('Source and separate backup configuration must be supplied.');
if (process.env.S3_BUCKET === process.env.BACKUP_S3_BUCKET || process.env.AWS_ACCESS_KEY_ID === process.env.BACKUP_AWS_ACCESS_KEY_ID) throw new Error('Separate backup bucket and credentials required.');
if (!/^[a-f0-9]{64}$/i.test(process.env.BACKUP_ENCRYPTION_KEY)) throw new Error('Invalid escrowed backup key.');
const key = Buffer.from(process.env.BACKUP_ENCRYPTION_KEY, 'hex');
const hash = value => createHash('sha256').update(value).digest('hex');
function encrypt(bytes) {
  const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(bytes), cipher.final()]);
  return Buffer.concat([Buffer.from('DMXD1'), iv, cipher.getAuthTag(), ciphertext]);
}
function decrypt(bytes) {
  if (bytes.subarray(0, 5).toString() !== 'DMXD1') throw new Error('Invalid document archive.');
  const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(5, 17));
  cipher.setAuthTag(bytes.subarray(17, 33));
  return Buffer.concat([cipher.update(bytes.subarray(33)), cipher.final()]);
}
function client(backup) {
  const endpoint = process.env[backup ? 'BACKUP_ENDPOINT_URL' : 'AWS_ENDPOINT_URL_S3'];
  if (endpoint && new URL(endpoint).protocol !== 'https:') throw new Error('HTTPS storage endpoints required.');
  return new S3Client({ endpoint: endpoint || undefined, region: process.env[backup ? 'BACKUP_AWS_REGION' : 'AWS_REGION'] || 'ap-southeast-1', forcePathStyle: true,
    credentials: { accessKeyId: process.env[backup ? 'BACKUP_AWS_ACCESS_KEY_ID' : 'AWS_ACCESS_KEY_ID'], secretAccessKey: process.env[backup ? 'BACKUP_AWS_SECRET_ACCESS_KEY' : 'AWS_SECRET_ACCESS_KEY'] } });
}
const pgUrl = new URL(process.env.DATABASE_URL);
pgUrl.searchParams.set('sslmode', 'verify-full'); pgUrl.searchParams.delete('sslaccept');
const source = client(false), backup = client(true), db = new Client({ connectionString: pgUrl.href });
const prefix = `operations/document-backups/${randomUUID()}`;
const manifest = { createdAt: new Date().toISOString(), documents: [] };
try {
  await db.connect(); await db.query('BEGIN READ ONLY');
  const { rows } = await db.query('SELECT DISTINCT "fileKey" FROM "PatientDocument" WHERE "fileKey" IS NOT NULL');
  for (const row of rows) {
    // Generated dental reports live in database notes, already included in the database archive.
    if (row.fileKey.startsWith('reports/')) continue;
    const result = await source.send(new GetObjectCommand({ Bucket: process.env.S3_BUCKET, Key: row.fileKey }));
    const bytes = Buffer.from(await result.Body.transformToByteArray());
    if (bytes.length > 50 * 1024 * 1024) throw new Error('Unexpected oversized clinical object; inspect before retrying.');
    const archiveKey = `${prefix}/objects/${randomUUID()}.aesgcm`;
    await backup.send(new PutObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: archiveKey, Body: encrypt(bytes), ServerSideEncryption: 'AES256', ContentType: 'application/octet-stream' }));
    const recovered = await backup.send(new GetObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: archiveKey }));
    const restored = decrypt(Buffer.from(await recovered.Body.transformToByteArray()));
    if (hash(restored) !== hash(bytes)) throw new Error('Document restoration checksum mismatch.');
    manifest.documents.push({ sourceKey: row.fileKey, archiveKey, sha256: hash(bytes), bytes: bytes.length });
  }
  await db.query('COMMIT');
  const archive = encrypt(Buffer.from(JSON.stringify(manifest)));
  await backup.send(new PutObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: `${prefix}/manifest.aesgcm`, Body: archive, ServerSideEncryption: 'AES256', ContentType: 'application/octet-stream' }));
  const recovered = await backup.send(new GetObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET, Key: `${prefix}/manifest.aesgcm` }));
  if (hash(decrypt(Buffer.from(await recovered.Body.transformToByteArray()))) !== hash(Buffer.from(JSON.stringify(manifest)))) throw new Error('Manifest restoration failed.');
  await mkdir('.verification', { recursive: true, mode: 0o700 });
  await writeFile(`.verification/document-recovery-${Date.now()}.json`, JSON.stringify({ verifiedAt: new Date().toISOString(), documentCount: manifest.documents.length, encryptedManifestKey: `${prefix}/manifest.aesgcm`, restoreVerified: true }, null, 2), { mode: 0o600 });
  console.log(`Document recovery verified for ${manifest.documents.length} objects. No source objects were modified.`);
} finally { await db.end(); source.destroy(); backup.destroy(); }
