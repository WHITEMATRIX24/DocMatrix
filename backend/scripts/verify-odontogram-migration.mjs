// Called only by the disposable-database harness, never against an operator database.
import { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const url = process.env.BATCH1_DATABASE_URL;
const target = new URL(url);
assert(target.hostname === '127.0.0.1' && target.port === '55440'
  && target.username === 'batch_security' && target.pathname === '/postgres'
  && target.searchParams.get('schema') === 'batch1_security', 'Disposable local database required');
const client = new Client({ connectionString: url });
await client.connect();
const migration = await readFile('prisma/migrations/20261208120000_odontogram_reference_ownership/migration.sql', 'utf8');
try {
  await client.query('CREATE SCHEMA odontogram_migration_preflight; SET search_path TO odontogram_migration_preflight');
  for (const table of ['PatientOdontogram', 'Appointment', 'Invoice', 'TreatmentPlan']) {
    await client.query(`CREATE TABLE "${table}" (id TEXT PRIMARY KEY, "patientId" TEXT NOT NULL, "clinicId" TEXT NOT NULL)`);
    await client.query(`INSERT INTO "${table}" VALUES ('valid', 'patient-a', 'clinic-a'), ('wrong-patient', 'patient-b', 'clinic-a'), ('foreign', 'patient-c', 'clinic-b')`);
  }
  await client.query('CREATE UNIQUE INDEX "Appointment_id_patientId_clinicId_key" ON "Appointment" (id, "patientId", "clinicId")');
  await client.query(`CREATE TABLE "OdontogramTreatment" (id TEXT PRIMARY KEY, "patientId" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL, "odontogramId" TEXT NOT NULL REFERENCES "PatientOdontogram"(id),
    "appointmentId" TEXT, "invoiceId" TEXT, "treatmentPlanId" TEXT)`);
  for (const field of ['appointmentId', 'invoiceId', 'treatmentPlanId', 'odontogramId']) {
    for (const value of ['foreign', 'wrong-patient', 'missing', '']) {
      // A mismatched chart must exist to satisfy the old single-column FK.
      if (field === 'odontogramId' && ['missing', ''].includes(value)) continue;
      await client.query('DELETE FROM "OdontogramTreatment"');
      await client.query('INSERT INTO "OdontogramTreatment" (id, "patientId", "clinicId", "odontogramId") VALUES ($1, $2, $3, $4)', ['preserved-treatment', 'patient-a', 'clinic-a', 'valid']);
      await client.query(`UPDATE "OdontogramTreatment" SET "${field}"=$1`, [value]);
      const before = (await client.query('SELECT * FROM "OdontogramTreatment"')).rows;
      await assert.rejects(client.query(migration), /Invalid treatment IDs: preserved-treatment/);
      await client.query('ROLLBACK');
      assert.deepEqual((await client.query('SELECT * FROM "OdontogramTreatment"')).rows, before);
      assert.equal((await client.query("SELECT count(*)::int AS n FROM pg_indexes WHERE schemaname='odontogram_migration_preflight' AND indexname='Invoice_id_patientId_clinicId_key'")).rows[0].n, 0);
    }
  }
  await client.query('DELETE FROM "OdontogramTreatment"');
  await client.query(`INSERT INTO "OdontogramTreatment" VALUES ('valid-treatment', 'patient-a', 'clinic-a', 'valid', 'valid', 'valid', 'valid')`);
  await client.query(migration);
  assert.equal((await client.query('SELECT count(*)::int AS n FROM "OdontogramTreatment"')).rows[0].n, 1);
  console.log('Odontogram migration preflight passed: invalid links block atomically; valid links migrate unchanged.');
} finally {
  await client.query('ROLLBACK');
  await client.query('SET search_path TO public; DROP SCHEMA IF EXISTS odontogram_migration_preflight CASCADE');
  await client.end();
}
