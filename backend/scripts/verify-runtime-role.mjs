// Permission rehearsal only on the disposable local cluster; never accepts a deployment URL.
import { Client } from 'pg';
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
const url = new URL(process.env.BATCH1_DATABASE_URL || '');
assert(url.hostname === '127.0.0.1' && url.port === '55440' && url.username === 'batch_security'
  && url.searchParams.get('schema') === 'batch1_security', 'Disposable local database required.');
const db = new Client({ connectionString: url.href });
try {
  await db.connect();
  await db.query('SET search_path TO batch1_security, public');
  const sql = (await readFile('ops/runtime-role.sql', 'utf8')).replace(/\bpublic\b/g, '"batch1_security"');
  await db.query(sql);
  await db.query('SET ROLE docmatrix_runtime');
  const permission = (await db.query(`SELECT has_schema_privilege(current_user,'batch1_security','CREATE') AS ddl,
    r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolbypassrls AS elevated FROM pg_roles r WHERE r.rolname=current_user`)).rows[0];
  assert.equal(permission.ddl, false); assert.equal(permission.elevated, false);
  await db.query('SELECT 1 FROM "Patient" LIMIT 0');
  await db.query('UPDATE "AuditEvent" SET "forwardAttempts"="forwardAttempts" WHERE false');
  for (const statement of ['UPDATE "AuditEvent" SET description=description WHERE false',
    'DELETE FROM "ConsentRevision" WHERE false', 'UPDATE "InventoryMovement" SET reason=reason WHERE false',
    'DELETE FROM "InventoryMovement" WHERE false', 'UPDATE "FinancialChangeHistory" SET reason=reason WHERE false',
    'DELETE FROM "FinancialChangeHistory" WHERE false', 'DELETE FROM "Invoice" WHERE false',
    'DELETE FROM "InvoicePayment" WHERE false', 'DELETE FROM "Expense" WHERE false',
    'DELETE FROM "ServiceTariff" WHERE false', 'SELECT 1 FROM "_prisma_migrations" LIMIT 0']) {
    await assert.rejects(db.query(statement), error => error.code === '42501');
  }
  console.log('Runtime role rehearsal passed: application access permitted; DDL, audit tampering and migration-history access denied.');
} finally { await db.query('RESET ROLE').catch(() => {}); await db.end(); }
