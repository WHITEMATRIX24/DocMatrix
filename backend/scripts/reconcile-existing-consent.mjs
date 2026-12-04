// Match first, then register existing changes using Prisma's supported hotfix
// reconciliation. Never executes migration SQL or reads clinical records.
import { Client } from 'pg';
import { randomBytes, createHash } from 'node:crypto';
import { readFile, readdir, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { prepareScriptEnvironment } from './env-runtime.mjs';

const targets = ['20261201130000_consent_workflow', '20261202090000_consent_provenance'];
const apply = process.argv.includes('--apply');
assert(process.argv.slice(2).every(arg => arg === '--apply' || arg === '--confirm-production'), 'Only --apply (and --confirm-production in production) are supported; omit --apply for a dry run.');
await prepareScriptEnvironment({ requireDbUrl: true, requireConfirmFlag: apply, confirmFlag: '--confirm-production', logTarget: true });
const raw = process.env.DATABASE_URL;
const url = new URL(raw);
const schema = url.searchParams.get('schema') || 'public';
const neon = url.hostname.endsWith('.neon.tech');
const disposable = raw === process.env.BATCH1_DATABASE_URL && url.hostname === '127.0.0.1'
  && url.port === '55440' && url.username === 'batch_security' && schema === 'batch1_security';
assert(neon || disposable, 'Expected configured Neon or the guarded disposable test database.');
const tlsUrl = new URL(url);
for (const key of ['sslmode', 'sslrootcert', 'sslcert', 'sslkey']) tlsUrl.searchParams.delete(key);
const db = new Client({ connectionString: tlsUrl.toString(),
  ...(neon ? { ssl: { rejectUnauthorized: true }, enableChannelBinding: true } : {}),
  connectionTimeoutMillis: 15000, application_name: 'docmatrix_consent_history_reconciliation',
});
const cliUrl = new URL(url);
if (neon) cliUrl.searchParams.set('sslaccept', 'strict');
const env = { ...process.env, DATABASE_URL: cliUrl.toString() };
const quote = text => '"' + text.replaceAll('"', '""') + '"';
const sha = data => createHash('sha256').update(data).digest('hex');
const normalizedHashes = sql => [sha(sql), sha(sql.replaceAll('\r\n','\n')), sha(sql.replaceAll('\r\n','\n').replaceAll('\n','\r\n'))];
let stage = 'connect';
let directory;
let wroteHistory = false;
const migrationSql = new Map();

async function command(args) {
  const output = await new Promise((accept, reject) => {
    const child = spawn(process.execPath, ['node_modules/prisma/build/index.js', ...args], {
      env, windowsHide: true, stdio: ['ignore','pipe','pipe'],
    });
    let log = '';
    child.stdout.on('data', bytes => { log += bytes; });
    child.stderr.on('data', bytes => { log += bytes; });
    child.once('error', reject);
    child.once('exit', code => accept({code,log}));
  });
  if (directory) await writeFile(join(directory, `${stage}-${randomBytes(3).toString('hex')}.log`), output.log, {mode:0o600});
  assert.equal(output.code, 0, `Prisma ${stage} failed; review the private operation log.`);
}
async function history() {
  await db.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    await db.query("SET LOCAL statement_timeout='15s'");
    await db.query("SET LOCAL lock_timeout='2s'");
    await db.query('SET LOCAL search_path TO '+quote(schema));
    for (const [name, sql] of migrationSql) {
      const start = sql.indexOf('-- Reject unexpected existing definitions');
      assert(start >= 0, `Catalog checks missing: ${name}`);
      const checks = sql.slice(start, sql.lastIndexOf('COMMIT;'));
      assert(!/\b(CREATE|ALTER|INSERT|UPDATE|DELETE|DROP|TRUNCATE)\s+(TABLE|INDEX|INTO|FROM|COLUMN)\b/i.test(checks), 'Catalog checks must be read-only.');
      await db.query(checks);
    }
    return (await db.query(`SELECT id,migration_name,checksum,started_at,finished_at,rolled_back_at,applied_steps_count
      FROM ${quote(schema)}."_prisma_migrations" ORDER BY migration_name,started_at,id`)).rows;
  } finally { await db.query('ROLLBACK'); }
}

try {
  await db.connect();
  if (neon) assert(db.connection.stream.encrypted && db.connection.stream.authorized, 'Verified TLS required.');
  for (const name of targets) migrationSql.set(name, await readFile(join('prisma/migrations',name,'migration.sql'),'utf8'));
  stage = 'catalog-preflight';
  const before = await history();
  assert(!before.some(row => !row.finished_at && !row.rolled_back_at), 'Resolve unfinished migrations separately.');
  const applied = before.filter(row => row.finished_at && !row.rolled_back_at);
  const names = (await readdir('prisma/migrations',{withFileTypes:true})).filter(e=>e.isDirectory()).map(e=>e.name);
  const legacy = JSON.parse(await readFile('prisma/legacy-migrations.json','utf8'));
  for (const row of applied) {
    if (names.includes(row.migration_name)) {
      const sql = await readFile(join('prisma/migrations',row.migration_name,'migration.sql'),'utf8');
      assert(normalizedHashes(sql).includes(row.checksum), `Checksum mismatch: ${row.migration_name}`);
    } else {
      const known = legacy[row.migration_name];
      assert(known && known.checksum === row.checksum && applied.some(m=>m.migration_name===known.reconciledBy), 'Unacknowledged missing migration source.');
    }
  }
  const pending = names.filter(name=>!applied.some(row=>row.migration_name===name));
  assert(pending.every(name=>targets.includes(name)), 'Unrelated migrations are pending; reconcile separately.');
  await mkdir('.verification',{recursive:true});
  directory = await mkdtemp(resolve('.verification','consent-history-'));
  // Bookkeeping metadata only: no patient data and no historical error logs.
  await writeFile(join(directory,'migration-history-before.json'),JSON.stringify(before,null,2),{mode:0o600});
  stage = 'full-schema-preflight';
  await command(['migrate','diff','--from-schema-datasource','prisma/schema.prisma','--to-schema-datamodel','prisma/schema.prisma','--exit-code']);
  const plan = {createdAt:new Date().toISOString(),apply,scope:'migration history only',patientRowsRead:false,
    patientTablesChanged:false,pending,files:Object.fromEntries([...migrationSql].map(([name,sql])=>[name,sha(sql)])),directory};
  await writeFile(join(directory,'plan.json'),JSON.stringify(plan,null,2),{mode:0o600});
  if (apply) {
    for (const name of pending.sort()) {
      // Recheck the same live definitions immediately before each resolve.
      await history();
      assert.equal(sha(await readFile(join('prisma/migrations',name,'migration.sql'),'utf8')),plan.files[name], 'Migration file changed during preflight.');
      stage = 'resolve-'+name;
      await command(['migrate','resolve','--applied',name]);
      wroteHistory = true;
    }
    stage = 'verify-history';
    const after = await history();
    for (const old of before) assert.deepEqual(after.find(row=>row.id===old.id),old,'Pre-existing migration record changed.');
    const added = after.filter(row=>!before.some(old=>old.id===row.id));
    assert.deepEqual(added.map(row=>row.migration_name).sort(),pending.sort());
    for (const name of targets) assert(after.some(row=>row.migration_name===name && row.finished_at && !row.rolled_back_at
      && normalizedHashes(migrationSql.get(name)).includes(row.checksum)),`Missing matching applied migration: ${name}`);
    stage = 'full-schema-postflight';
    await command(['migrate','diff','--from-schema-datasource','prisma/schema.prisma','--to-schema-datamodel','prisma/schema.prisma','--exit-code']);
    await writeFile(join(directory,'migration-history-after.json'),JSON.stringify(after,null,2),{mode:0o600});
    plan.newlyRecordedMigrations = pending;
    plan.existingMigrationRecordsUnchanged = before.length;
  }
  plan.success = true;
  plan.liveHistoryUpdated = neon && wroteHistory;
  await writeFile(join(directory,'proof.json'),JSON.stringify(plan,null,2),{mode:0o600});
  console.log(JSON.stringify(plan,null,2));
} catch(error) {
  console.error(JSON.stringify({success:false,stage,code:error.code||error.constructor.name,
    historyMayHaveBeenUpdated:wroteHistory,patientTablesChanged:false,patientRowsRead:false,directory}));
  process.exitCode=1;
} finally { try { await db.query('ROLLBACK'); } catch {} await db.end().catch(()=>{}); }
