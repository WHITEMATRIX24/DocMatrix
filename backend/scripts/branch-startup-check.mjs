// Upgrade and startup rehearsal for branch staff management on the disposable local cluster.
// Boots the built application (the real AppModule, via dist/main.js) with a restricted runtime
// login and calls it over HTTP. Run `npm run build` first, then:
//   node scripts/isolated-db.mjs --startup
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from 'pg';

const source = new URL(process.env.BATCH1_DATABASE_URL || '');
assert(source.hostname === '127.0.0.1' && source.port === '55440' && source.username === 'batch_security', 'Disposable local database required.');
const main = path.resolve('dist/main.js');
assert(existsSync(main), 'Build the backend first: npm run build');

const migration = '20261217090000_branch_staff_management';
const database = 'branch_startup';
const work = mkdtempSync(path.join(tmpdir(), 'branch-startup-'));
const urlFor = (user = source.username, password = source.password) => {
  const url = new URL(source.href);
  url.username = user; url.password = password; url.pathname = `/${database}`; url.searchParams.set('schema', 'public');
  return url.href;
};
const connect = async href => { const client = new Client({ connectionString: href.split('?')[0] }); await client.connect(); return client; };
const pass = message => console.log(`  ok  ${message}`);
let server, owner, runtime, app, log = '';

try {
  server = await connect(source.href);
  await server.query(`CREATE DATABASE ${database}`);

  // Deploy from copies: prisma.config.ts in the repository would apply every migration.
  cpSync('prisma/schema.prisma', path.join(work, 'schema.prisma'));
  mkdirSync(path.join(work, 'migrations'));
  const deploy = filter => {
    for (const name of readdirSync('prisma/migrations').filter(filter)) {
      cpSync(path.join('prisma/migrations', name), path.join(work, 'migrations', name), { recursive: true });
    }
    execFileSync(process.execPath, [path.resolve('node_modules/prisma/build/index.js'), 'migrate', 'deploy', '--schema', path.join(work, 'schema.prisma')],
      { cwd: work, env: { ...process.env, DATABASE_URL: urlFor() }, stdio: 'pipe' });
  };

  console.log('Deployment order rehearsal');
  const runtimeSql = readFileSync('ops/runtime-role.sql', 'utf8');
  deploy(name => name < migration || name === 'migration_lock.toml');
  owner = await connect(urlFor());
  await owner.query(runtimeSql.split('\n').filter(line => !line.includes('public."Branch"')).join('\n'));
  const password = randomBytes(24).toString('hex');
  await owner.query(`CREATE ROLE branch_runtime LOGIN PASSWORD '${password}' IN ROLE docmatrix_runtime`);
  deploy(() => true);
  runtime = await connect(urlFor('branch_runtime', password));
  await assert.rejects(runtime.query('SELECT 1 FROM "Branch" LIMIT 0'), error => error.code === '42501');
  pass('after migration alone the runtime login cannot read "Branch"');
  await owner.query(runtimeSql);
  await runtime.query('SELECT 1 FROM "Branch" LIMIT 0');
  const granted = (await runtime.query(`SELECT has_table_privilege('"Branch"','SELECT') AS s, has_table_privilege('"Branch"','INSERT') AS i,
    has_table_privilege('"Branch"','UPDATE') AS u, has_table_privilege('"Branch"','DELETE') AS d`)).rows[0];
  assert.deepEqual(granted, { s: true, i: true, u: true, d: false });
  pass('after runtime-role.sql: SELECT, INSERT, UPDATE granted and DELETE refused on "Branch"');

  console.log('Application startup');
  const port = 30000 + Math.floor(Math.random() * 20000);
  // A minimal environment in an empty directory, so no .env file or real credential is picked up.
  app = spawn(process.execPath, [main], {
    cwd: work,
    env: {
      PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP,
      NODE_ENV: 'development', PORT: String(port), DATABASE_URL: urlFor('branch_runtime', password),
      JWT_SECRET: randomBytes(48).toString('hex'), AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  app.stdout.on('data', chunk => { log += chunk; });
  app.stderr.on('data', chunk => { log += chunk; });
  for (let i = 0; !log.includes('DocMatrix Backend running'); i++) {
    assert(app.exitCode === null && i < 120, 'Application did not start.');
    await delay(500);
  }
  pass('dist/main.js started as the runtime login');

  const base = `http://127.0.0.1:${port}`, clinic = '/clinics/my-clinic';
  const request = async (method, route, { token, body, status = method === 'POST' ? 201 : 200 } = {}) => {
    const response = await fetch(base + route, {
      method, body: body && JSON.stringify(body),
      headers: { ...(body && { 'content-type': 'application/json' }), ...(token && { authorization: `Bearer ${token}` }) },
    });
    const text = await response.text();
    assert.equal(response.status, status, `${method} ${route} returned ${response.status}: ${text.slice(0, 300)}`);
    return text ? JSON.parse(text) : null;
  };
  const secret = 'Startup-Check-Passw0rd!';
  const signIn = async email => (await request('POST', '/auth/login', { body: { email, password: secret }, status: 200 })).token;

  await request('POST', '/auth/register-clinic', { body: { fullName: 'Owner', clinicName: 'Startup Clinic', email: 'owner@example.test', password: secret, mobile: '9999999999', city: 'Kochi' } });
  for (let i = 0; !(await owner.query(`SELECT 1 FROM "User" WHERE email='owner@example.test'`)).rowCount; i++) {
    assert(i < 40, 'Registration was not processed.');
    await delay(500);
  }
  const ownerToken = await signIn('owner@example.test');
  const as = (method, route, options = {}) => request(method, clinic + route, { token: ownerToken, ...options });

  console.log('Branch and staff endpoints: Organization Admin');
  const [primary] = await as('GET', '/branches');
  assert(primary.isPrimary && primary.name === 'Main Branch');
  pass('registration created the Main Branch');
  const second = await as('POST', '/branches', { body: { name: 'Calicut' } });
  await as('PATCH', `/branches/${second.id}`, { body: { city: 'Kozhikode' } });
  const member = (email, role, branchId) => as('POST', '/staff', { body: { email: `${email}@example.test`, fullName: email, password: secret, role, branchId } });
  const admin = await member('admin', 'BRANCH_ADMIN', primary.id);
  const doctor = await member('doctor', 'DOCTOR', primary.id);
  const nurse = await member('nurse', 'NURSE', second.id);
  assert.equal((await as('GET', '/staff')).length, 4);
  assert.deepEqual((await as('GET', `/staff?branchId=${second.id}`)).map(s => s.id), [nurse.id]);
  assert.deepEqual(await as('GET', '/staff?branchId=unassigned').then(rows => rows.filter(s => s.role !== 'ORGANIZATION_ADMIN')), []);
  assert((await as('GET', '/staff/roles')).some(r => r.value === 'ORGANIZATION_ADMIN'));
  await as('PATCH', `/branches/${primary.id}`, { body: { isActive: false }, status: 400 });
  await as('PATCH', `/branches/${second.id}`, { body: { isActive: false }, status: 409 });
  await as('GET', '/export');
  await as('GET', '/activity-log');
  pass('create, edit and list branches and staff; export and activity log');

  console.log('Branch and staff endpoints: Branch Admin');
  const adminToken = await signIn('admin@example.test');
  const by = (method, route, options = {}) => request(method, clinic + route, { token: adminToken, ...options });
  assert.deepEqual((await by('GET', '/branches')).map(b => b.id), [primary.id]);
  assert(!(await by('GET', '/staff')).some(s => s.id === nurse.id));
  await by('PATCH', `/staff/${nurse.id}`, { body: { fullName: 'No' }, status: 404 });
  await by('PATCH', `/staff/${doctor.id}`, { body: { fullName: 'Edited' } });
  await by('POST', '/branches', { body: { name: 'No' }, status: 403 });
  await by('GET', '/export', { status: 403 });
  await by('GET', '/activity-log', { status: 403 });
  pass('limited to own branch; no export or activity log in a multi-branch clinic');

  await as('PATCH', `/staff/${doctor.id}`, { body: { branchId: second.id } });
  await as('DELETE', `/staff/${nurse.id}`);
  await as('DELETE', `/staff/${doctor.id}`);
  await as('PATCH', `/branches/${second.id}`, { body: { isActive: false } });
  pass('move and remove staff; deactivate the emptied branch');

  console.log('Branch Admin without a branch (single active branch)');
  await owner.query('UPDATE "User" SET "branchId"=NULL WHERE id=$1', [admin.id]);
  await request('GET', '/auth/me', { token: adminToken });
  for (const route of ['/export', '/activity-log', '/staff', '/practitioners', '/branches']) {
    const body = await by('GET', route, { status: 403 });
    assert(!JSON.stringify(body).includes('@example.test'));
  }
  pass('403 with no staff information; /auth/me still works');

  const events = (await owner.query(`SELECT DISTINCT action FROM "AuditEvent" WHERE module='Staff'`)).rows.map(r => r.action);
  for (const action of ['STAFF_CREATED', 'STAFF_UPDATED', 'STAFF_BRANCH_CHANGED', 'STAFF_REMOVED']) assert(events.includes(action), `Missing audit event ${action}`);
  pass('staff audit events written by the runtime login');
  console.log('Branch startup check passed.');
} catch (error) {
  console.error(log.slice(-4000));
  throw error;
} finally {
  if (app && app.exitCode === null) {
    const exited = new Promise(resolve => app.once('exit', resolve));
    app.kill();
    await exited;
  }
  await runtime?.end().catch(() => {});
  await owner?.end().catch(() => {});
  await server?.query(`DROP DATABASE IF EXISTS ${database} WITH (FORCE)`).catch(() => {});
  await server?.query('DROP ROLE IF EXISTS branch_runtime').catch(() => {});
  await server?.end().catch(() => {});
  rmSync(work, { recursive: true, force: true });
}
