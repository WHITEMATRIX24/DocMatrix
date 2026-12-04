// Consistent application-database backup, encrypted AES-256-GCM archive,
// and isolated restore + migration rehearsal. Source DB stays READ ONLY.
import { Client } from 'pg';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import { userInfo } from 'node:os';
import {
  MAGIC_DB_LOGICAL,
  MAGIC_DB_PGDUMP,
  buildPgClientConfig,
  collectTableFingerprints,
  decryptEnvelope,
  discoverPostgresTools,
  encryptEnvelope,
  exportLogicalSnapshot,
  restoreLogicalSnapshot,
  sanitizeSecretText,
  sendRecoveryAlert,
  sha256Hex,
  spawnDisposablePostgres,
  validateBackupKey,
} from './backup-lib.mjs';
import { prepareScriptEnvironment } from './env-runtime.mjs';

const args = new Set(process.argv.slice(2));
const argValue = (prefix) => {
  const match = process.argv.find((a) => a.startsWith(prefix));
  return match ? match.slice(prefix.length) : undefined;
};

const allowEphemeralTestKey = args.has('--ephemeral-test-key');
const requestedMode = argValue('--mode=') || 'auto';
const restorePort = Number(argValue('--restore-port=') || '55442');
const customOutDir = argValue('--output-dir=');

const workspace = resolve('..');
const directory = customOutDir
  ? resolve(customOutDir)
  : resolve('.verification', `release-${new Date().toISOString().replace(/[:.]/g, '-')}`);
if (!directory.startsWith(workspace + sep)) {
  throw new Error('Unsafe recovery directory outside workspace');
}
await mkdir(directory, { recursive: true, mode: 0o700 });
const log = join(directory, 'operations.log');

async function run(command, cmdArgs, env = process.env) {
  return new Promise((done, fail) => {
    const child = spawn(command, cmdArgs, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    child.stdout.on('data', (data) => { output += data; });
    child.stderr.on('data', (data) => { output += data; });
    child.once('error', fail);
    child.once('exit', async (code) => {
      await appendFile(log, sanitizeSecretText(output));
      if (code === 0) done(output);
      else fail(new Error(`Recovery operation failed (${command.split(/[\\/]/).pop()}); details retained in private operations.log`));
    });
  });
}

if (process.platform === 'win32') {
  await run('icacls.exe', [
    directory,
    '/inheritance:r',
    '/grant:r',
    `${userInfo().username}:(OI)(CI)F`,
    '*S-1-5-18:(OI)(CI)F',
    '*S-1-5-32-544:(OI)(CI)F',
  ]);
}

const dbEnvReport = await prepareScriptEnvironment({ requireDbUrl: true, logTarget: true });

const tools = await discoverPostgresTools();
if (!tools.initdb || !tools.postgres) {
  throw new Error('PostgreSQL initdb/postgres binaries are required for isolated restore verification.');
}

const canUsePgDump = Boolean(tools.pgDump && tools.pgRestore && tools.psql);
let engine;
if (requestedMode === 'pg_dump') {
  if (!canUsePgDump) throw new Error('Requested --mode=pg_dump but pg_dump/pg_restore/psql binaries were not found.');
  engine = 'pg_dump';
} else if (requestedMode === 'logical') {
  engine = 'pg-logical-snapshot';
} else {
  engine = canUsePgDump ? 'pg_dump' : 'pg-logical-snapshot';
}

const keyState = validateBackupKey(process.env, { allowEphemeralTestKey });
const sourceConfig = await buildPgClientConfig(process.env.DATABASE_URL, directory);
const sourceSchema = sourceConfig.schema || 'public';

const proof = {
  createdAt: new Date().toISOString(),
  sourceEnvironment: dbEnvReport.environment,
  sourceDeclaredDatabaseEnv: dbEnvReport.declaredDatabaseEnv,
  sourceTarget: dbEnvReport.targetSafe,
  scope: `${sourceSchema} schema including application migration history`,
  engine,
  directory,
  sharedDatabaseChanged: false,
  keyEscrow: {
    keyFingerprint: keyState.keyFingerprint,
    ephemeralTestKey: keyState.ephemeral,
    escrowReferenceConfigured: keyState.escrowReferenceConfigured,
    compliantForProduction: !keyState.ephemeral && keyState.escrowReferenceConfigured,
  },
};

let server;
let original;
let target;
const restoreDir = join(directory, 'restore-data');
const dumpFile = join(directory, 'database.dump');
const recoveredFile = join(directory, 'recovered.dump');
const preData = join(directory, 'restore-schema.sql');

try {
  original = new Client({
    host: sourceConfig.host,
    port: sourceConfig.port,
    user: sourceConfig.user,
    password: sourceConfig.password,
    database: sourceConfig.database,
    ssl: sourceConfig.ssl,
  });
  await original.connect();
  await original.query(`SET search_path TO "${sourceSchema.replaceAll('"', '""')}", public`);
  await original.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  await original.query("SET LOCAL TIME ZONE 'UTC'");
  proof.serverVersion = (await original.query('SHOW server_version')).rows[0].server_version;
  proof.source = await collectTableFingerprints(original, sourceSchema);
  proof.migrations = (
    await original.query(
      'SELECT migration_name, checksum, finished_at, rolled_back_at FROM "_prisma_migrations" ORDER BY migration_name',
    )
  ).rows;

  let plaintextData;
  let magic;
  let archiveName;

  if (engine === 'pg_dump') {
    const snapshotId = (await original.query('SELECT pg_export_snapshot() AS id')).rows[0].id;
    const sourceEnv = {
      ...process.env,
      PGHOST: sourceConfig.host,
      PGPORT: String(sourceConfig.port),
      PGUSER: sourceConfig.user,
      PGPASSWORD: sourceConfig.password,
      PGDATABASE: sourceConfig.database,
      PGSSLMODE: sourceConfig.sslMode,
      ...(sourceConfig.caFile ? { PGSSLROOTCERT: sourceConfig.caFile } : {}),
    };
    await run(
      tools.pgDump,
      ['--format=custom', `--schema=${sourceSchema}`, '--no-owner', '--no-acl', `--snapshot=${snapshotId}`, `--file=${dumpFile}`],
      sourceEnv,
    );
    await original.query('COMMIT');
    await original.end();
    original = null;
    plaintextData = await readFile(dumpFile);
    magic = MAGIC_DB_PGDUMP;
    archiveName = 'database.dump.aesgcm';
  } else {
    const logicalSnapshot = await exportLogicalSnapshot(original, sourceSchema);
    await original.query('COMMIT');
    await original.end();
    original = null;
    plaintextData = Buffer.from(JSON.stringify(logicalSnapshot), 'utf8');
    magic = MAGIC_DB_LOGICAL;
    archiveName = 'database.snapshot.aesgcm';
  }

  proof.dumpSha256 = sha256Hex(plaintextData);
  const encrypted = encryptEnvelope(magic, plaintextData, keyState.key);
  const archivePath = join(directory, archiveName);
  await writeFile(archivePath, encrypted, { mode: 0o600 });
  proof.archiveFile = archiveName;
  proof.archiveMagic = magic;
  proof.encryptedSha256 = sha256Hex(encrypted);

  // Immediately verify independent decryption and tamper/digest integrity.
  const fromDisk = await readFile(archivePath);
  const { plaintext: recoveredPlaintext } = decryptEnvelope([magic], fromDisk, keyState.key);
  if (sha256Hex(recoveredPlaintext) !== proof.dumpSha256) {
    throw new Error('Encrypted archive recovery integrity failed');
  }

  const restorePassword = randomBytes(24).toString('hex');
  server = await spawnDisposablePostgres({
    initdbPath: tools.initdb,
    postgresPath: tools.postgres,
    dataDir: restoreDir,
    port: restorePort,
    user: 'release_restore',
    password: restorePassword,
    logFile: log,
  });

  const targetDbUrl = `postgresql://release_restore:${restorePassword}@127.0.0.1:${restorePort}/postgres?schema=${encodeURIComponent(sourceSchema)}`;
  const cloneEnv = {
    ...process.env,
    DATABASE_URL: targetDbUrl,
    NODE_ENV: 'test',
    APP_ENV: 'test',
    DATABASE_ENV: 'test',
  };

  if (engine === 'pg_dump') {
    await writeFile(recoveredFile, recoveredPlaintext);
    const targetEnv = {
      ...process.env,
      PGHOST: '127.0.0.1',
      PGPORT: String(restorePort),
      PGUSER: 'release_restore',
      PGPASSWORD: restorePassword,
      PGDATABASE: 'postgres',
      PGSSLMODE: 'disable',
    };
    await run(
      tools.pgRestore,
      ['--section=pre-data', '--clean', '--if-exists', '--no-owner', '--no-acl', `--file=${preData}`, recoveredFile],
      targetEnv,
    );
    const schemaSql = await readFile(preData, 'utf8');
    const vendorLines = schemaSql.match(/^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=\d+\);\r?$/gm) || [];
    await writeFile(preData, schemaSql.replace(/^ALTER TABLE ONLY .+ ALTER COLUMN .+ SET \(pg_attver=\d+\);\r?$/gm, ''));
    proof.portability = { removedVendorColumnMetadataStatements: vendorLines.length, unchangedArchive: true };
    await run(tools.psql, ['-X', '--set=ON_ERROR_STOP=on', '--dbname=postgres', `--file=${preData}`], targetEnv);
    await run(
      tools.pgRestore,
      ['--section=data', '--section=post-data', '--exit-on-error', '--no-owner', '--no-acl', '--dbname=postgres', recoveredFile],
      targetEnv,
    );
    await unlink(preData).catch(() => {});
  } else {
    // Deploy exact Prisma schema migrations into fresh disposable cluster, then restore rows/sequences.
    await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], cloneEnv);
    target = new Client({
      host: '127.0.0.1',
      port: restorePort,
      user: 'release_restore',
      password: restorePassword,
      database: 'postgres',
    });
    await target.connect();
    const parsedSnapshot = JSON.parse(recoveredPlaintext.toString('utf8'));
    await restoreLogicalSnapshot(target, parsedSnapshot);
    await target.end();
    target = null;
  }

  target = new Client({
    host: '127.0.0.1',
    port: restorePort,
    user: 'release_restore',
    password: restorePassword,
    database: 'postgres',
  });
  await target.connect();
  await target.query(`SET search_path TO "${sourceSchema.replaceAll('"', '""')}", public`);
  await target.query("SET TIME ZONE 'UTC'");
  const restored = await collectTableFingerprints(target, sourceSchema);
  await target.end();
  target = null;

  if (JSON.stringify(restored) !== JSON.stringify(proof.source)) {
    const diffTables = Object.keys({ ...proof.source, ...restored }).filter(
      (tbl) => JSON.stringify(restored[tbl]) !== JSON.stringify(proof.source[tbl]),
    );
    throw new Error(`Restored row counts or content digests differ from source database in tables: ${diffTables.join(', ')}`);
  }
  proof.restoreVerified = true;
  console.log(`Verified encrypted (${engine}) recovery of ${Object.keys(restored).length} application tables.`);

  await run(process.execPath, ['node_modules/prisma/build/index.js', 'migrate', 'deploy'], cloneEnv);
  await run(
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
    cloneEnv,
  );
  proof.migrationRehearsalVerified = true;
  console.log('Migration rehearsal passed on the restored copy. Source database remained read-only and unchanged.');
} catch (error) {
  proof.failure = sanitizeSecretText(error?.message || 'Recovery failed');
  console.error(proof.failure);
  await sendRecoveryAlert({
    rule: 'BACKUP_VERIFICATION_FAILED',
    severity: 'critical',
    title: 'Encrypted database backup/restore verification failed',
    summary: proof.failure,
    metadata: { engine, directory },
  });
  process.exitCode = 1;
} finally {
  await original?.end().catch(() => {});
  await target?.end().catch(() => {});
  await unlink(dumpFile).catch(() => {});
  await unlink(recoveredFile).catch(() => {});
  await unlink(preData).catch(() => {});
  if (server && server.exitCode === null) {
    const ended = new Promise((done) => server.once('exit', done));
    server.kill();
    await ended;
  }
  await writeFile(join(directory, 'proof.json'), JSON.stringify(proof, null, 2));
  if (restoreDir.startsWith(directory + sep) && directory.startsWith(workspace + sep)) {
    await rm(restoreDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
  }
  console.log(`Recovery evidence: ${join(directory, 'proof.json')}`);
}
