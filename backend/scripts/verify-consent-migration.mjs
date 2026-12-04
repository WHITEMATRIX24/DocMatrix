// Runs only on a new embedded localhost cluster; never reads an operator-supplied database URL.
import EmbeddedPostgres from 'embedded-postgres';
import { Client } from 'pg';
import { randomBytes } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { resolve, join, sep } from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const migration = '20261202120000_reconcile_consent_template_schema';
const provenanceMigration = '20261204090000_reconcile_consent_provenance';
const root = resolve('.verification');
await mkdir(root, { recursive: true });
const work = await mkdtemp(join(root, 'consent-migration-'));
if (!work.startsWith(root + sep)) throw new Error('Unsafe temporary database directory.');
const password = randomBytes(24).toString('hex');
const pg = new EmbeddedPostgres({
  databaseDir: join(work, 'postgres'), port: 55440, user: 'batch_security', password,
  persistent: true, createPostgresUser: false, autoRehydrateSymlinks: true,
  initdbFlags: ['--encoding=UTF8'], postgresFlags: ['-h', '127.0.0.1'],
});
const databaseUrl = name => `postgresql://batch_security:${password}@127.0.0.1:55440/${name}?schema=batch1_security`;
const prisma = 'node_modules/prisma/build/index.js';
let server;
let pgCtl;

function run(args, database = 'postgres', expectFailure = false) {
  const url = databaseUrl(database);
  const target = new URL(url);
  assert.equal(target.hostname, '127.0.0.1');
  assert.equal(target.port, '55440');
  return new Promise((accept, reject) => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, DATABASE_URL: url, BATCH1_DATABASE_URL: url,
        JWT_SECRET: randomBytes(48).toString('hex'), NODE_ENV: 'test' },
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', code => (expectFailure ? code !== 0 && code !== null : code === 0)
      ? accept() : reject(new Error(`Consent migration check failed (${code}).`)));
  });
}
async function connect(database = 'postgres') {
  const client = new Client({ connectionString: databaseUrl(database) });
  await client.connect();
  await client.query('SET search_path TO batch1_security, public');
  return client;
}
async function verify(database) {
  await run([prisma, 'db', 'execute', '--schema', 'prisma/schema.prisma', '--file',
    'prisma/migrations/20261119101000_reconcile_existing_integration_schema/migration.sql'], database);
  await run([prisma, 'migrate', 'diff', '--from-schema-datasource', 'prisma/schema.prisma',
    '--to-schema-datamodel', 'prisma/schema.prisma', '--exit-code'], database);
  await run(['node_modules/vitest/vitest.mjs', 'run', 'src/clinical/consent-workflow.postgres.spec.ts', '--maxWorkers=1'], database);
}

async function reproduceInspectedLayout(client) {
  // Independent metadata captured with read-only queries, not our migration SQL.
  const layout = JSON.parse(await readFile('test/fixtures/consent-neon-layout.json', 'utf8'));
  const quote = value => '"' + value.replaceAll('"', '""') + '"';
  const types = { text: 'TEXT', bool: 'BOOLEAN', int4: 'INTEGER', jsonb: 'JSONB', timestamp: 'TIMESTAMP(3)', timestamptz: 'TIMESTAMPTZ(6)' };
  for (const table of ['ConsentTemplate', 'PatientConsent']) {
    const cols = layout.columns.filter(c => c.table_name === table);
    const definition = c => {
      assert(types[c.udt_name], 'Unexpected fixture type');
      return `${quote(c.column_name)} ${types[c.udt_name]}${c.is_nullable === 'NO' ? ' NOT NULL' : ''}${c.column_default === null ? '' : ` DEFAULT ${c.column_default}`}`;
    };
    await client.query(`CREATE TABLE IF NOT EXISTS ${quote(table)} (${cols.map(definition).join(', ')})`);
    const existing = new Set((await client.query(`SELECT column_name FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name=$1`, [table])).rows.map(c => c.column_name));
    for (const col of cols) {
      if (!existing.has(col.column_name)) await client.query(`ALTER TABLE ${quote(table)} ADD COLUMN ${definition(col)}`);
      else await client.query(`ALTER TABLE ${quote(table)} ALTER COLUMN ${quote(col.column_name)} ${col.column_default === null ? 'DROP DEFAULT' : `SET DEFAULT ${col.column_default}`}`);
    }
  }
  for (const constraint of layout.constraints) {
    const found = await client.query('SELECT 1 FROM pg_constraint WHERE conrelid=$1::regclass AND conname=$2', [quote(constraint.table_name), constraint.conname]);
    if (!found.rowCount) await client.query(`ALTER TABLE ${quote(constraint.table_name)} ADD CONSTRAINT ${quote(constraint.conname)} ${constraint.definition}`);
  }
  for (const index of layout.indexes) {
    const sql = index.indexdef.replace('CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ')
      .replace('CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ').replace(' ON public.', ' ON ');
    await client.query(sql);
  }
}

try {
  await pg.initialise();
  const platform = process.platform === 'win32' ? 'windows' : process.platform;
  const { postgres, pg_ctl } = await import(`@embedded-postgres/${platform}-${process.arch}`);
  pgCtl = pg_ctl;
  server = spawn(postgres, ['-D', join(work, 'postgres'), '-p', '55440', '-h', '127.0.0.1'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((accept, reject) => {
    const timer = setTimeout(() => reject(new Error('Disposable PostgreSQL startup timed out.')), 30000);
    const failed = error => { clearTimeout(timer); reject(error); };
    const exited = code => failed(new Error(`Disposable PostgreSQL exited (${code}).`));
    server.once('error', failed);
    server.once('exit', exited);
    let startup = '';
    server.stderr.on('data', chunk => {
      startup += chunk.toString();
      if (startup.includes('database system is ready to accept connections')) {
        clearTimeout(timer);
        server.removeListener('exit', exited);
        accept();
      }
    });
  });

  // Copy migration history before this change into a unique ignored directory.
  // The real schema, migration files and operator databases are never rewritten.
  const baseline = join(work, 'migrations');
  await mkdir(baseline);
  const entries = await readdir('prisma/migrations', { withFileTypes: true });
  assert(entries.some(entry => entry.name === migration), 'Consent migration is missing.');
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name < migration) await cp(join('prisma/migrations', entry.name), join(baseline, entry.name), { recursive: entry.isDirectory() });
  }
  const config = join(work, 'baseline.config.ts');
  await writeFile(config, `import { defineConfig } from 'prisma/config';\nexport default defineConfig({...${JSON.stringify({
    schema: resolve('prisma/schema.prisma'), migrations: { path: baseline }, engine: 'classic',
  })}, datasource: { url: process.env.DATABASE_URL }});\n`);
  console.log('UPGRADE: deploying previous migration history to disposable PostgreSQL.');
  await run([prisma, 'migrate', 'deploy', '--config', config]);

  const client = await connect();
  let previous;
  try {
    await client.query(`INSERT INTO "Clinic" (id, name, slug, email, phone, "updatedAt")
      VALUES ('legacy-consent-clinic', 'Synthetic Legacy Clinic', 'legacy-consent-clinic', 'legacy@example.test', '000', NOW());
      INSERT INTO "Patient" (id, "clinicId", "patientCode", "firstName", "lastName", "dateOfBirth", mobile, "updatedAt")
      VALUES ('legacy-consent-patient', 'legacy-consent-clinic', 'LEGACY-1', 'Synthetic', 'Legacy', '2000-01-01', '000', NOW());`);
    for (const status of ['Signed', 'Pending', 'Declined', 'Revoked']) {
      await client.query(`INSERT INTO "PatientConsent" (id, "clinicId", "patientId", "consentType", status, "recordedBy",
        "signatureData", "evidenceHash", "consentText", notes, "revokedAt", "updatedAt")
        VALUES ($1, 'legacy-consent-clinic', 'legacy-consent-patient', 'Legacy consent', $2, 'Synthetic legacy dentist',
          $3, $4, 'Original synthetic wording', 'Preserve this note', $5, NOW())`,
      [`legacy-${status}`, status, status === 'Signed' || status === 'Revoked' ? 'Original synthetic signature' : null,
        `original-evidence-${status}`, status === 'Revoked' ? new Date('2026-01-01') : null]);
    }
    await client.query(`INSERT INTO "ConsentRevision" (id, "consentId", "clinicId", "actorId", action, snapshot, "evidenceHash")
      VALUES ('legacy-revision', 'legacy-Signed', 'legacy-consent-clinic', 'legacy-actor', 'SIGNED', '{"status":"Signed"}', 'original-evidence-Signed')`);
    previous = (await client.query('SELECT to_jsonb(c) AS record FROM "PatientConsent" c ORDER BY id')).rows;
    const oldRevision = (await client.query('SELECT to_jsonb(c) AS record FROM "ConsentRevision" c')).rows;

    console.log('UPGRADE: applying additive consent migration without db push.');
    await run([prisma, 'migrate', 'deploy']);
    const after = (await client.query('SELECT to_jsonb(c) AS record FROM "PatientConsent" c ORDER BY id')).rows;
    assert.equal(after.length, previous.length);
    for (let i = 0; i < previous.length; i++) {
      for (const [key, value] of Object.entries(previous[i].record)) assert.deepEqual(after[i].record[key], value, `Legacy field changed: ${key}`);
      assert.equal(after[i].record.patientAccepted, false);
      assert.equal(after[i].record.guardianAuthorized, false);
      assert.equal(after[i].record.patientSignature, null);
      assert.equal(after[i].record.documentVersion, 1);
    }
    assert.deepEqual((await client.query('SELECT to_jsonb(c) AS record FROM "ConsentRevision" c')).rows, oldRevision);
    console.log('UPGRADE PASS: all four legacy statuses, original fields and append-only revision preserved.');
    await client.query('CREATE DATABASE consent_fresh');
  } finally { await client.end(); }
  await verify('postgres');
  console.log('FRESH: deploying all tracked migrations without db push.');
  await run([prisma, 'migrate', 'deploy'], 'consent_fresh');
  await verify('consent_fresh');

  // Reproduce Neon's already-created consent structures without recording the
  // two new migrations, using synthetic data only. Adoption must be a no-op on
  // existing consent records and must still pass a complete schema diff.
  const admin = await connect();
  try {
    await admin.query('CREATE DATABASE consent_existing');
    await admin.query('CREATE DATABASE consent_incompatible');
  } finally { await admin.end(); }
  for (const database of ['consent_existing', 'consent_incompatible']) {
    console.log(`EXISTING: preparing synthetic ${database} layout.`);
    await run([prisma, 'migrate', 'deploy', '--config', config], database);
    const existing = await connect(database);
    try {
      await reproduceInspectedLayout(existing);
      await existing.query(`INSERT INTO "Clinic" (id, name, slug, email, phone, "updatedAt")
        VALUES ('existing-clinic', 'Synthetic Existing Clinic', 'existing-clinic', 'existing@example.test', '000', NOW());
        INSERT INTO "Patient" (id, "clinicId", "patientCode", "firstName", "lastName", "dateOfBirth", mobile, "updatedAt")
        VALUES ('existing-patient', 'existing-clinic', 'EXISTING-1', 'Synthetic', 'Existing', '2000-01-01', '000', NOW());
        INSERT INTO "ConsentTemplate" (id, "clinicId", title, "procedureType", "updatedAt", "isApproved", "sourceReference")
        VALUES ('existing-template', 'existing-clinic', 'Existing template', 'Existing procedure', NOW(), true, 'Synthetic source');
        INSERT INTO "PatientConsent" (id, "clinicId", "patientId", "templateId", "consentType", "recordedBy", status,
          "patientSignature", "signatureData", "patientAccepted", "evidenceHash", "documentPath", "sourceReference", "updatedAt")
        VALUES ('existing-consent', 'existing-clinic', 'existing-patient', 'existing-template', 'Existing consent', 'Synthetic clinician',
          'COMPLETED', 'Original synthetic signature', 'Original evidence', true, 'original-hash', 'synthetic/path', 'Synthetic source', NOW());`);
      const snapshot = async () => (await existing.query(`SELECT jsonb_build_object(
        'templates', (SELECT jsonb_agg(to_jsonb(t) ORDER BY id) FROM "ConsentTemplate" t),
        'consents', (SELECT jsonb_agg(to_jsonb(c) ORDER BY id) FROM "PatientConsent" c)) AS value`)).rows[0].value;
      const before = await snapshot();
      if (database === 'consent_incompatible') {
        await existing.query('ALTER TABLE "PatientConsent" ALTER COLUMN "documentVersion" SET DEFAULT 2');
        await run([prisma, 'migrate', 'deploy'], database, true);
        assert.equal((await existing.query(`SELECT count(*)::int AS count FROM "_prisma_migrations"
          WHERE migration_name=$1 AND finished_at IS NOT NULL AND rolled_back_at IS NULL`, [provenanceMigration])).rows[0].count, 0);
        assert.deepEqual(await snapshot(), before);
        console.log('INCOMPATIBLE PASS: mismatching existing definition rejected; no records changed.');
      } else {
        await run([prisma, 'db', 'execute', '--schema', 'prisma/schema.prisma', '--file',
          'prisma/migrations/20261119101000_reconcile_existing_integration_schema/migration.sql'], database);
        // Deploy both forward consent migrations onto an already-populated layout, including retries.
        await run([prisma, 'migrate', 'deploy'], database);
        for (const name of [migration, provenanceMigration]) {
          await existing.query(await readFile(join('prisma/migrations', name, 'migration.sql'), 'utf8'));
        }
        await run([prisma, 'migrate', 'deploy'], database);
        assert.deepEqual(await snapshot(), before);
        console.log('EXISTING PASS: forward consent migrations and retries preserve approved templates, signatures, evidence and provenance.');
      }
    } finally { await existing.end(); }
    if (database === 'consent_existing') await verify(database);
  }
  console.log('PASS: fresh, legacy-upgrade and existing-layout databases match Prisma; incompatible layout safely rejected.');
} finally {
  if (server && server.exitCode === null) {
    const exited = new Promise(accept => server.once('exit', accept));
    if (pgCtl) await new Promise(r => spawn(pgCtl, ['-D', join(work, 'postgres'), 'stop', '-m', 'immediate'], { stdio: 'ignore' }).once('exit', r).once('error', r));
    if (server.exitCode === null) server.kill();
    await exited;
  }
  server?.stderr?.destroy();
}
