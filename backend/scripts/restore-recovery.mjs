// Dedicated encrypted database + object-storage restore & rollback CLI.
// Defaults to restoring into an isolated disposable cluster unless an explicit
// target DATABASE_URL + --confirm-target-overwrite are passed.
import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { Client } from 'pg';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  MAGIC_DB_LOGICAL,
  MAGIC_DB_PGDUMP,
  buildPgClientConfig,
  collectTableFingerprints,
  decryptEnvelope,
  discoverPostgresTools,
  restoreLogicalSnapshot,
  sanitizeSecretText,
  sha256Hex,
  spawnDisposablePostgres,
  validateBackupKey,
} from './backup-lib.mjs';
import { prepareScriptEnvironment, dbEnvModule } from './env-runtime.mjs';

const args = process.argv.slice(2);
const hasFlag = (flag) => args.includes(flag);
const argValue = (prefix) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : undefined;
};

const archivePathArg = argValue('--archive=');
const s3KeyArg = argValue('--db-s3-key=');
const expectedProofArg = argValue('--proof=');
const targetDbUrlArg = argValue('--target-database-url=');
const objectArchiveDir = argValue('--object-archive=');
const objectTargetDir = argValue('--object-target-dir=');
const confirmOverwrite = hasFlag('--confirm-target-overwrite');
const port = Number(argValue('--restore-port=') || '55443');

await prepareScriptEnvironment({ requireDbUrl: false });

if (!archivePathArg && !s3KeyArg) {
  throw new Error('Specify --archive=<path_to_aesgcm> or --db-s3-key=<offsite_s3_key>.');
}

const keyState = validateBackupKey(process.env, { allowEphemeralTestKey: false });
const workspace = resolve('..');
const workDir = resolve('.verification', `restore-drill-${Date.now()}`);
if (!workDir.startsWith(workspace + sep)) {
  throw new Error('Unsafe workDir outside workspace.');
}
await mkdir(workDir, { recursive: true, mode: 0o700 });

async function runCmd(cmd, cmdArgs, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(cmd, cmdArgs, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (c) => { out += c; });
    child.stderr.on('data', (c) => { out += c; });
    child.once('error', fail);
    child.once('exit', (code) => {
      if (code === 0) done(out);
      else fail(new Error(`Command ${cmd.split(/[\\/]/).pop()} exited ${code}: ${sanitizeSecretText(out.slice(-500))}`));
    });
  });
}

let server;
let targetClient;
const restoreDir = join(workDir, 'pg-data');
const recoveredDump = join(workDir, 'recovered.dump');
const preDataSql = join(workDir, 'pre-data.sql');

try {
  let encryptedBuf;
  if (s3KeyArg) {
    const client = new S3Client({
      endpoint: process.env.BACKUP_ENDPOINT_URL || undefined,
      region: process.env.BACKUP_AWS_REGION || process.env.AWS_REGION || 'ap-southeast-1',
      credentials: {
        accessKeyId: process.env.BACKUP_AWS_ACCESS_KEY_ID || '',
        secretAccessKey: process.env.BACKUP_AWS_SECRET_ACCESS_KEY || '',
      },
      forcePathStyle: true,
      maxAttempts: 2,
    });
    try {
      const resp = await client.send(
        new GetObjectCommand({ Bucket: process.env.BACKUP_S3_BUCKET || '', Key: s3KeyArg }),
      );
      encryptedBuf = Buffer.from(await resp.Body.transformToByteArray());
    } finally {
      client.destroy();
    }
  } else {
    encryptedBuf = await readFile(resolve(archivePathArg));
  }

  const { magic, plaintext } = decryptEnvelope(
    [MAGIC_DB_PGDUMP, MAGIC_DB_LOGICAL],
    encryptedBuf,
    keyState.key,
  );
  const decryptedSha256 = sha256Hex(plaintext);

  let expectedProof = null;
  if (expectedProofArg) {
    expectedProof = JSON.parse(await readFile(resolve(expectedProofArg), 'utf8'));
  }

  let targetUrl = targetDbUrlArg;
  const usingDisposableCluster = !targetUrl;
  if (targetUrl) {
    const targetReport = dbEnvModule.assertDatabaseEnvironmentIsolation(
      { ...process.env, DATABASE_URL: targetUrl },
      { requireUrl: true },
    );
    if (
      expectedProof?.sourceEnvironment &&
      expectedProof.sourceEnvironment !== targetReport.environment
    ) {
      throw new Error(
        `Refusing cross-environment restore (${expectedProof.sourceEnvironment} backup into ${targetReport.environment} target database).`,
      );
    }
    if (!targetReport.isLoopback && !confirmOverwrite) {
      throw new Error('Refusing to overwrite a non-local target database without --confirm-target-overwrite.');
    }
  } else {
    const tools = await discoverPostgresTools();
    if (!tools.initdb || !tools.postgres) {
      throw new Error('PostgreSQL binaries unavailable to spawn disposable restore cluster.');
    }
    const pw = randomBytes(24).toString('hex');
    server = await spawnDisposablePostgres({
      initdbPath: tools.initdb,
      postgresPath: tools.postgres,
      dataDir: restoreDir,
      port,
      user: 'release_restore',
      password: pw,
      logFile: join(workDir, 'restore.log'),
    });
    targetUrl = `postgresql://release_restore:${pw}@127.0.0.1:${port}/postgres?schema=public`;
  }

  const pgCfg = await buildPgClientConfig(targetUrl, workDir);
  const schema = pgCfg.schema || 'public';
  const prismaEnv = {
    ...process.env,
    DATABASE_URL: targetUrl,
    ...(usingDisposableCluster
      ? { NODE_ENV: 'test', APP_ENV: 'test', DATABASE_ENV: 'test' }
      : {}),
  };

  if (magic === MAGIC_DB_PGDUMP) {
    const tools = await discoverPostgresTools();
    if (!tools.pgRestore || !tools.psql) {
      throw new Error('Restoring DMXB1 custom dump requires pg_restore and psql binaries.');
    }
    await writeFile(recoveredDump, plaintext);
    const pgEnv = {
      ...process.env,
      PGHOST: pgCfg.host,
      PGPORT: String(pgCfg.port),
      PGUSER: pgCfg.user,
      PGPASSWORD: pgCfg.password,
      PGDATABASE: pgCfg.database,
      PGSSLMODE: pgCfg.sslMode,
      ...(pgCfg.caFile ? { PGSSLROOTCERT: pgCfg.caFile } : {}),
    };
    await runCmd(
      tools.pgRestore,
      ['--section=pre-data', '--clean', '--if-exists', '--no-owner', '--no-acl', `--file=${preDataSql}`, recoveredDump],
      pgEnv,
    );
    const schemaSql = await readFile(preDataSql, 'utf8');
    await writeFile(preDataSql, schemaSql.replace(/^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=\d+\);\r?$/gm, ''));
    await runCmd(tools.psql, ['-X', '--set=ON_ERROR_STOP=on', `--dbname=${pgCfg.database}`, `--file=${preDataSql}`], pgEnv);
    await runCmd(
      tools.pgRestore,
      ['--section=data', '--section=post-data', '--exit-on-error', '--no-owner', '--no-acl', `--dbname=${pgCfg.database}`, recoveredDump],
      pgEnv,
    );
  } else {
    const snapshot = JSON.parse(plaintext.toString('utf8'));
    await runCmd(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], prismaEnv);
    targetClient = new Client({
      host: pgCfg.host,
      port: pgCfg.port,
      user: pgCfg.user,
      password: pgCfg.password,
      database: pgCfg.database,
      ssl: pgCfg.ssl,
    });
    await targetClient.connect();
    await restoreLogicalSnapshot(targetClient, snapshot);
    await targetClient.end();
    targetClient = null;
  }

  targetClient = new Client({
    host: pgCfg.host,
    port: pgCfg.port,
    user: pgCfg.user,
    password: pgCfg.password,
    database: pgCfg.database,
    ssl: pgCfg.ssl,
  });
  await targetClient.connect();
  await targetClient.query(`SET search_path TO "${schema.replaceAll('"', '""')}", public`);
  await targetClient.query("SET TIME ZONE 'UTC'");
  const restoredFingerprints = await collectTableFingerprints(targetClient, schema);

  if (expectedProof) {
    if (expectedProof.dumpSha256 && expectedProof.dumpSha256 !== decryptedSha256) {
      throw new Error('Decrypted archive SHA-256 differs from expected proof.json dumpSha256.');
    }
    if (expectedProof.source && JSON.stringify(restoredFingerprints) !== JSON.stringify(expectedProof.source)) {
      throw new Error('Restored table fingerprints do not match expected source proof.');
    }
  }

  let objectVerification = null;
  if (objectArchiveDir && objectTargetDir) {
    await runCmd(
      process.execPath,
      [
        'scripts/backup-object-storage.mjs',
        'restore',
        `--archive-dir=${resolve(objectArchiveDir)}`,
        `--target-dir=${resolve(objectTargetDir)}`,
      ],
      process.env,
    );
    const docsRes = await targetClient.query('SELECT "fileKey" FROM "PatientDocument" WHERE "archivedAt" IS NULL');
    const missing = [];
    for (const row of docsRes.rows) {
      try {
        await readFile(join(resolve(objectTargetDir), row.fileKey));
      } catch {
        missing.push(row.fileKey);
      }
    }
    if (missing.length > 0) {
      throw new Error(`Restored object directory missing ${missing.length} active DB PatientDocument files.`);
    }
    objectVerification = {
      restoredDocsVerifiedAgainstDb: docsRes.rows.length,
      missingCount: 0,
    };
  }

  await targetClient.end();
  targetClient = null;

  await runCmd(
    process.execPath,
    [
      'node_modules/prisma/build/index.js',
      'migrate',
      'diff',
      '--from-schema-datasource',
      'prisma/schema.prisma',
      '--to-schema-datamodel',
      'prisma/schema.prisma',
      '--exit-code',
    ],
    prismaEnv,
  );

  const report = {
    restoredAt: new Date().toISOString(),
    magic,
    decryptedSha256,
    tableCount: Object.keys(restoredFingerprints).length,
    schemaParityVerified: true,
    objectVerification,
  };
  await writeFile(join(workDir, 'restore-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await targetClient?.end().catch(() => {});
  await unlink(recoveredDump).catch(() => {});
  await unlink(preDataSql).catch(() => {});
  if (server && server.exitCode === null) {
    const ended = new Promise((done) => server.once('exit', done));
    server.kill();
    await ended;
  }
  await rm(restoreDir, { recursive: true, force: true, maxRetries: 3, retryDelay: 300 }).catch(() => {});
}
