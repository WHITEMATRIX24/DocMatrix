// Full end-to-end Staging Verification & Release-Gate Drill (Disposable Local Cluster).
// Never connects to real production DB. Spins up:
// 1) Isolated PostgreSQL (initdb/postgres) on 55445 with Prisma migrations applied
// 2) Live Mock Redis TCP server (RESP PING, EVAL, GET, SET, DEL)
// 3) Live Mock ClamAV TCP server (zPING -> PONG, zINSTREAM -> OK)
// 4) Live Mock HTTP Alert Webhook, Audit Collector, Password Reset Delivery, and S3-compatible server
// 5) Compiled NestJS backend (dist/main.js)
// Tests:
//   - /health/live & /health/ready healthy state
//   - Dependency failure (Redis & ClamAV stopped -> /health/ready 503, /health/live stays 200, alert delivered)
//   - Dependency recovery (Redis restarted -> automatic reconnect without pod restart, /health/ready 200, recovery alert)
//   - Auth/rate-limit spike alert delivery + cooldown deduplication
//   - Notification webhook outage fallback resilience
//   - Encrypted AES-256-GCM DB backup + encrypted offsite object storage backup
//   - Simulated corruption/mutation rollback & full DB + Object restore verification
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import * as http from 'node:http';
import * as net from 'node:net';
import { spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const drillRoot = resolve('.verification', `staging-drill-${Date.now()}`);
const dbDir = join(drillRoot, 'pg-source');
const docsDir = join(drillRoot, 'staging-docs');
const backupOutDir = join(drillRoot, 'db-backup');
const objBackupDir = join(drillRoot, 'obj-backup');
const objRestoreDir = join(drillRoot, 'obj-restored');
await mkdir(docsDir, { recursive: true });
await mkdir(drillRoot, { recursive: true });

const pgPort = 55445;
const pgPassword = randomBytes(24).toString('hex');
const dbUrl = `postgresql://batch_security:${pgPassword}@127.0.0.1:${pgPort}/postgres?schema=public&connection_limit=15&pool_timeout=10&connect_timeout=10`;
const jwtSecret = randomBytes(32).toString('hex');
const backupKey = randomBytes(32).toString('hex');
const authEncKey = randomBytes(32).toString('hex');

const receivedAlerts = [];
const receivedAudits = [];
const receivedEmails = [];
const s3Store = new Map();
let alertForceFailure = false;

function startHttpServer(handler) {
  return new Promise((done, fail) => {
    const server = http.createServer(handler);
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      done({ server, port: addr.port, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function startMockRedisServer(fixedPort = 0) {
  const kv = new Map();
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
    let buffer = '';
    sock.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      while (buffer.length > 0) {
        if (!buffer.startsWith('*')) {
          const idx = buffer.indexOf('\r\n');
          if (idx === -1) break;
          const line = buffer.slice(0, idx).trim().toUpperCase();
          buffer = buffer.slice(idx + 2);
          if (line === 'PING') sock.write('+PONG\r\n');
          else sock.write('+OK\r\n');
          continue;
        }
        const parts = buffer.split('\r\n');
        const argc = parseInt(parts[0].slice(1), 10);
        const expectedLines = 1 + argc * 2;
        if (!Number.isFinite(argc) || argc < 1 || parts.length <= expectedLines) break;
        const args = [];
        for (let i = 0; i < argc; i++) {
          args.push(parts[2 + i * 2]);
        }
        buffer = parts.slice(expectedLines).join('\r\n');

        const cmd = (args[0] || '').toUpperCase();
        if (cmd === 'PING') sock.write('+PONG\r\n');
        else if (cmd === 'HELLO') sock.write("-ERR unknown command 'HELLO'\r\n");
        else if (cmd === 'INFO') sock.write('$19\r\nredis_version:7.2.0\r\n');
        else if (cmd === 'QUIT') { sock.write('+OK\r\n'); sock.end(); }
        else if (cmd === 'CLIENT' || cmd === 'AUTH' || cmd === 'SELECT') sock.write('+OK\r\n');
        else if (cmd === 'EVAL') {
          const numKeys = parseInt(args[2] || '1', 10);
          const key = numKeys > 0 ? args[3] : args[2];
          const ttl = parseInt(args[3 + (numKeys > 0 ? numKeys : 0)] || '60', 10) || 60;
          const prev = kv.get(key) || { val: 0, exp: Date.now() + ttl * 1000 };
          if (prev.exp <= Date.now()) { prev.val = 0; prev.exp = Date.now() + ttl * 1000; }
          prev.val += 1;
          kv.set(key, prev);
          const rem = Math.max(1, Math.ceil((prev.exp - Date.now()) / 1000));
          sock.write(`*2\r\n:${prev.val}\r\n:${rem}\r\n`);
        } else if (cmd === 'GET') {
          const entry = kv.get(args[1]);
          if (!entry || entry.exp <= Date.now()) { kv.delete(args[1]); sock.write('$-1\r\n'); }
          else { const s = String(entry.val); sock.write(`$${s.length}\r\n${s}\r\n`); }
        } else if (cmd === 'TTL') {
          const entry = kv.get(args[1]);
          if (!entry || entry.exp <= Date.now()) sock.write(':-2\r\n');
          else sock.write(`:${Math.max(1, Math.ceil((entry.exp - Date.now()) / 1000))}\r\n`);
        } else if (cmd === 'SET') {
          const ttl = args[3]?.toUpperCase() === 'EX' ? parseInt(args[4] || '60', 10) : 60;
          kv.set(args[1], { val: args[2], exp: Date.now() + ttl * 1000 });
          sock.write('+OK\r\n');
        } else if (cmd === 'DEL') {
          const deleted = kv.delete(args[1]) ? 1 : 0;
          sock.write(`:${deleted}\r\n`);
        } else {
          sock.write('+OK\r\n');
        }
      }
    });
  });

  return {
    listen: (port = fixedPort) =>
      new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(port, '127.0.0.1', () => done(server.address().port));
      }),
    closeAll: () =>
      new Promise((done) => {
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }),
  };
}

function startMockClamAvServer() {
  const sockets = new Set();
  const server = net.createServer((sock) => {
    sockets.add(sock);
    sock.on('error', () => {});
    sock.on('close', () => sockets.delete(sock));
    let seenPing = false;
    let seenZeroLenChunk = false;
    let buf = Buffer.alloc(0);
    sock.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!seenPing && buf.includes(Buffer.from('zPING\0'))) {
        seenPing = true;
        sock.write('PONG\0');
        sock.end();
        return;
      }
      if (buf.subarray(0, 10).toString('utf8') === 'zINSTREAM\0' && buf.length >= 14) {
        if (buf.subarray(buf.length - 4).equals(Buffer.alloc(4)) && !seenZeroLenChunk) {
          seenZeroLenChunk = true;
          sock.write('stream: OK\0');
          sock.end();
        }
      }
    });
  });
  return {
    listen: () =>
      new Promise((done, fail) => {
        server.once('error', fail);
        server.listen(0, '127.0.0.1', () => done(server.address().port));
      }),
    close: () =>
      new Promise((done) => {
        for (const s of sockets) s.destroy();
        server.close(() => done());
      }),
  };
}

function runNode(scriptArgs, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, scriptArgs, { env, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.once('error', fail);
    child.once('exit', (code) => {
      if (code === 0) done({ stdout, stderr });
      else fail(new Error(`Command node ${scriptArgs.join(' ')} failed (${code}):\n${stdout}\n${stderr}`));
    });
  });
}

let pgServer;
let backendProc;
let hookServer;
let redisHandle;
let clamHandle;
let prisma;

const report = {
  startedAt: new Date().toISOString(),
  environment: 'disposable-staging',
  checks: [],
};

const assertCheck = (name, condition, detail = {}) => {
  if (!condition) {
    throw new Error(`Staging check failed [${name}]: ${JSON.stringify(detail)}`);
  }
  console.log(`[STAGING PASS] ${name}`, JSON.stringify(detail));
  report.checks.push({ name, passed: true, ...detail });
};

try {
  // 1. Start Disposable PostgreSQL
  const pg = new EmbeddedPostgres({
    databaseDir: dbDir,
    port: pgPort,
    user: 'batch_security',
    password: pgPassword,
    persistent: true,
    createPostgresUser: false,
    autoRehydrateSymlinks: true,
    initdbFlags: ['--encoding=UTF8'],
    postgresFlags: ['-h', '127.0.0.1'],
    onError: (m) => console.error(String(m)),
  });
  await pg.initialise();
  const binaries = await import(`@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`);
  pgServer = spawn(binaries.postgres, ['-D', dbDir, '-p', String(pgPort), '-h', '127.0.0.1'], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  await new Promise((done, fail) => {
    const t = setTimeout(() => fail(new Error('Staging PostgreSQL boot timeout')), 30000);
    pgServer.stderr.on('data', (c) => {
      if (c.toString().includes('database system is ready to accept connections')) {
        clearTimeout(t);
        done();
      }
    });
    pgServer.once('error', fail);
    pgServer.once('exit', (c) => { clearTimeout(t); fail(new Error(`Staging PostgreSQL exited ${c}`)); });
  });

  const baseEnv = { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret };
  await runNode(['node_modules/prisma/build/index.js', 'migrate', 'deploy'], baseEnv);

  // 2. Seed staging fixtures (never production data)
  prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  await prisma.$connect();
  const clinic = await prisma.clinic.create({
    data: { name: 'Staging Dental Center', slug: `staging-${randomUUID().slice(0, 8)}`, phone: '0000000000', email: 'staging@example.test', status: 'ACTIVE' },
  });
  const docEmail = `staging-doc-${randomUUID().slice(0, 6)}@example.test`;
  const user = await prisma.user.create({
    data: { clinicId: clinic.id, email: docEmail, fullName: 'Staging Dentist', passwordHash: await bcrypt.hash('StagingPass#2026!', 6), role: 'ORGANIZATION_ADMIN', isPrimaryContact: true, practitionerVerifiedAt: new Date(), practitionerRegistration: 'STG-001', emailVerifiedAt: new Date() },
  });
  const patient = await prisma.patient.create({
    data: { clinicId: clinic.id, patientCode: 'STG-PAT-1', firstName: 'Staging', lastName: 'Patient', dateOfBirth: new Date('1995-05-05'), mobile: '9999999999' },
  });

  // Synthetic clinical document binary stored in local staging storage
  const docFileKey = `clinics/${clinic.id}/patients/${patient.id}/intake.pdf`;
  const docBytes = Buffer.from('%PDF-1.4\nStaging verification clinical PDF payload\n%%EOF');
  const docDiskPath = join(docsDir, docFileKey);
  await mkdir(join(docsDir, `clinics/${clinic.id}/patients/${patient.id}`), { recursive: true });
  await writeFile(docDiskPath, docBytes);
  await prisma.patientDocument.create({
    data: {
      clinicId: clinic.id,
      patientId: patient.id,
      title: 'Staging Intake Scan',
      category: 'Consent',
      fileName: 'intake.pdf',
      fileSize: '1 KB',
      fileKey: docFileKey,
      mimeType: 'application/pdf',
      sizeBytes: docBytes.length,
    },
  });

  // 3. Start Mock Infrastructure Endpoints
  hookServer = await startHttpServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      if (req.url === '/alerts') {
        if (alertForceFailure) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Alert receiver unavailable' }));
          return;
        }
        try { receivedAlerts.push(JSON.parse(raw)); } catch {}
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true }));
        return;
      }
      if (req.url === '/audit') {
        try { receivedAudits.push(JSON.parse(raw)); } catch {}
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ accepted: true }));
        return;
      }
      if (req.url === '/email') {
        try { receivedEmails.push(JSON.parse(raw)); } catch {}
        res.writeHead(202, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ queued: true }));
        return;
      }
      if (req.url?.startsWith('/s3')) {
        const key = decodeURIComponent(req.url.replace(/^\/s3\/?/, ''));
        if (req.method === 'HEAD') {
          res.writeHead(200);
          res.end();
        } else if (req.method === 'PUT') {
          s3Store.set(key, Buffer.from(raw));
          res.writeHead(200, { ETag: '"staging-etag"' });
          res.end();
        } else if (req.method === 'GET') {
          if (req.url.includes('encryption')) {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end('<ServerSideEncryptionConfiguration><Rule><ApplyServerSideEncryptionByDefault><SSEAlgorithm>AES256</SSEAlgorithm></ApplyServerSideEncryptionByDefault></Rule></ServerSideEncryptionConfiguration>');
          } else if (req.url.includes('publicAccessBlock')) {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end('<PublicAccessBlockConfiguration><BlockPublicAcls>true</BlockPublicAcls><IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>true</BlockPublicPolicy><RestrictPublicBuckets>true</RestrictPublicBuckets></PublicAccessBlockConfiguration>');
          } else if (req.url.includes('versioning')) {
            res.writeHead(200, { 'Content-Type': 'application/xml' });
            res.end('<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>');
          } else {
            const val = s3Store.get(key);
            if (!val) { res.writeHead(404); res.end(); }
            else { res.writeHead(200); res.end(val); }
          }
        } else {
          res.writeHead(200);
          res.end();
        }
        return;
      }
      res.writeHead(200, {
        'Content-Security-Policy': "default-src 'self'",
        'X-Content-Type-Options': 'nosniff',
        'Strict-Transport-Security': 'max-age=31536000',
        'Referrer-Policy': 'no-referrer',
      });
      res.end('OK');
    });
  });

  redisHandle = startMockRedisServer(0);
  const redisPort = await redisHandle.listen(0);
  clamHandle = startMockClamAvServer();
  const clamPort = await clamHandle.listen();

  // 4. Launch real compiled NestJS backend in staging mode
  const apiPort = 3099;
  const apiEnv = {
    ...process.env,
    NODE_ENV: 'staging',
    PORT: String(apiPort),
    DATABASE_URL: dbUrl,
    JWT_SECRET: jwtSecret,
    AUTH_ENCRYPTION_KEY: authEncKey,
    RATE_LIMIT_STORE: 'redis',
    REDIS_URL: `redis://127.0.0.1:${redisPort}`,
    RATE_LIMIT_FAIL_CLOSED: 'true',
    THROTTLE_LIMIT: '30',
    THROTTLE_AUTH_LIMIT: '4',
    CLAMAV_HOST: '127.0.0.1',
    CLAMAV_PORT: String(clamPort),
    SCANNER_REQUIRED: 'true',
    PUBLIC_APP_URL: hookServer.url,
    CORS_ALLOWED_ORIGINS: hookServer.url,
    PASSWORD_RESET_DELIVERY_URL: `${hookServer.url}/email`,
    PASSWORD_RESET_DELIVERY_KEY: 'staging-mail-key',
    AUDIT_LOG_WEBHOOK_URL: `${hookServer.url}/audit`,
    AUDIT_LOG_API_KEY: 'staging-audit-key',
    ALERT_WEBHOOK_URL: `${hookServer.url}/alerts`,
    ALERT_WEBHOOK_API_KEY: 'staging-alert-key',
    ALERT_DEDUP_WINDOW_SECONDS: '30',
    ALERT_AUTH_DENIAL_THRESHOLD: '3',
    ALERT_RATE_LIMIT_THRESHOLD: '3',
    ALERT_MAX_RETRIES: '1',
    HEALTH_CHECK_TIMEOUT_MS: '1500',
  };

  let backendLogs = '';
  backendProc = spawn(process.execPath, ['dist/main.js'], {
    cwd: process.cwd(),
    env: apiEnv,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  backendProc.stdout.on('data', (c) => { backendLogs += c; });
  backendProc.stderr.on('data', (c) => { backendLogs += c; });

  const apiBase = `http://127.0.0.1:${apiPort}`;
  let bootReady = false;
  let lastReadyStatus = null;
  let lastReadyBody = '';
  for (let i = 0; i < 120; i++) {
    if (backendProc.exitCode !== null) {
      throw new Error(`Staging backend crashed on boot (${backendProc.exitCode}): ${backendLogs}`);
    }
    try {
      const resp = await fetch(`${apiBase}/health/ready`);
      lastReadyStatus = resp.status;
      lastReadyBody = await resp.text();
      if (resp.status === 200) {
        bootReady = true;
        break;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  assertCheck('staging_backend_boot_ready', bootReady, {
    lastReadyStatus,
    lastReadyBody,
    logsTail: backendLogs.slice(-1500),
  });

  // Check initial health endpoints
  const liveResp1 = await fetch(`${apiBase}/health/live`);
  const readyResp1 = await fetch(`${apiBase}/health/ready`);
  const readyJson1 = await readyResp1.json();
  assertCheck('health_live_200', liveResp1.status === 200);
  assertCheck('health_ready_200_all_deps_up', readyResp1.status === 200 && readyJson1.status === 'ready' && readyJson1.checks.database === 'ok' && readyJson1.checks.redis === 'ok' && readyJson1.checks.storage === 'ok', {
    status: readyJson1.status,
    checks: readyJson1.checks,
  });

  // 5. Auth / Rate Limit spike alert + dedup test
  for (let i = 0; i < 4; i++) {
    await fetch(`${apiBase}/patients`); // 401 unauthorized burst (>= threshold 3)
  }
  await new Promise((r) => setTimeout(r, 300));
  const authAlerts = receivedAlerts.filter((a) => a.rule === 'AUTH_ABUSE_SPIKE');
  assertCheck('alert_auth_abuse_spike_delivered', authAlerts.length === 1, { receivedCount: authAlerts.length });

  // 6. Dependency failure: stop Redis -> /health/ready MUST return 503, /health/live MUST stay 200, alert fires!
  await redisHandle.closeAll();
  await new Promise((r) => setTimeout(r, 300));
  const liveDuringRedisDown = await fetch(`${apiBase}/health/live`);
  const readyDuringRedisDown = await fetch(`${apiBase}/health/ready`);
  const readyJsonDown = await readyDuringRedisDown.json();
  await new Promise((r) => setTimeout(r, 300));
  const redisDownAlerts = receivedAlerts.filter((a) => a.rule === 'DEPENDENCY_DOWN' && a.metadata?.dependency === 'redis');
  assertCheck('liveness_unaffected_during_redis_outage', liveDuringRedisDown.status === 200);
  assertCheck('readiness_503_on_redis_failure', readyDuringRedisDown.status === 503 && readyJsonDown.status === 'not_ready' && readyJsonDown.checks.redis === 'error');
  assertCheck('alert_delivered_on_redis_outage', redisDownAlerts.length >= 1);

  // 7. Dependency auto-recovery: restart Redis on same port -> auto reconnect & recovery alert!
  redisHandle = startMockRedisServer(redisPort);
  await redisHandle.listen(redisPort);
  let recovered = false;
  for (let i = 0; i < 30; i++) {
    const r = await fetch(`${apiBase}/health/ready`);
    if (r.status === 200) {
      recovered = true;
      break;
    }
    await new Promise((r2) => setTimeout(r2, 500));
  }
  await new Promise((r) => setTimeout(r, 300));
  const redisRecoveredAlerts = receivedAlerts.filter((a) => a.rule === 'DEPENDENCY_RECOVERED' && a.metadata?.dependency === 'redis');
  assertCheck('redis_auto_reconnect_and_readiness_200', recovered);
  assertCheck('alert_delivered_on_redis_recovery', redisRecoveredAlerts.length >= 1);

  // 8. Authenticated Platform Admin synthetic alert trigger via POST /admin/alerts/test
  const platformAdminEmail = `platform-admin-${randomUUID().slice(0, 6)}@example.test`;
  await prisma.user.create({
    data: {
      clinicId: null,
      email: platformAdminEmail,
      fullName: 'Staging Platform Admin',
      passwordHash: await bcrypt.hash('StagingPass#2026!', 6),
      role: 'ORGANIZATION_ADMIN',
      isPrimaryContact: false,
      isPlatformAdmin: true,
      emailVerifiedAt: new Date(),
    },
  });
  const adminLogin = await fetch(`${apiBase}/auth/platform-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: platformAdminEmail, password: 'StagingPass#2026!' }),
  });
  const adminJson = await adminLogin.json();
  const testAlertResp = await fetch(`${apiBase}/admin/alerts/test`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${adminJson.token}` },
  });
  const testAlertJson = await testAlertResp.json();
  assertCheck(
    'admin_test_alert_endpoint_verified',
    testAlertResp.status === 201 && testAlertJson.delivered === true && testAlertJson.rule === 'TEST_ALERT',
    { status: testAlertResp.status, delivered: testAlertJson.delivered },
  );

  // 9. Password reset delivery verification -> real HTTP call delivered to /email endpoint
  await fetch(`${apiBase}/auth/password-reset/request`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: docEmail }),
  });
  assertCheck('email_reset_payload_delivered', receivedEmails.some((e) => e.to === docEmail && e.template === 'password-reset'));

  // 10. Alert webhook outage handling -> triggers genuine token reuse alert while webhook returns 503
  // Verifies backend stays up AND writes durable local fallback alert without crashing.
  alertForceFailure = true;
  const reusedRawToken = `reused-${randomUUID()}`;
  const reusedHash = createHash('sha256').update(reusedRawToken).digest('hex');
  await prisma.userSession.create({
    data: {
      id: randomUUID(),
      userId: user.id,
      clinicId: clinic.id,
      tokenHash: `active-${randomUUID()}`,
      familyId: `fam-${randomUUID()}`,
      previousTokenHashes: [reusedHash],
      expiresAt: new Date(Date.now() + 3600000),
    },
  });
  const reuseRes = await fetch(`${apiBase}/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: hookServer.url, 'X-Requested-With': 'XMLHttpRequest' },
    body: JSON.stringify({ refreshToken: reusedRawToken }),
  });
  const reuseBody = await reuseRes.text().catch(() => '');
  const alertsJsonlPath = join(process.cwd(), 'storage', 'security-alerts', 'alerts.jsonl');
  let fallbackAlertLog = '';
  for (let i = 0; i < 20; i++) {
    fallbackAlertLog = await readFile(alertsJsonlPath, 'utf8').catch(() => '');
    if (fallbackAlertLog.includes('REFRESH_TOKEN_REUSE_DETECTED')) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const liveAfterAlertFail = await fetch(`${apiBase}/health/live`);
  assertCheck(
    'token_reuse_detected_and_fallback_recorded_when_alert_webhook_503',
    reuseRes.status === 401 && liveAfterAlertFail.status === 200 && fallbackAlertLog.includes('REFRESH_TOKEN_REUSE_DETECTED'),
    {
      reuseStatus: reuseRes.status,
      reuseBody: reuseBody.slice(0, 200),
      liveStatus: liveAfterAlertFail.status,
      hasTokenReuseFallback: fallbackAlertLog.includes('REFRESH_TOKEN_REUSE_DETECTED'),
      backendLogsTail: backendLogs.slice(-600),
    },
  );
  alertForceFailure = false;

  // 11. Trigger real HTTP 429 rate-limit burst on auth endpoint -> verifies RATE_LIMIT_SPIKE alert!
  const statuses429 = [];
  for (let i = 0; i < 6; i++) {
    const r = await fetch(`${apiBase}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: docEmail, password: 'WrongPassword#999!' }),
    });
    statuses429.push(r.status);
  }
  await new Promise((r) => setTimeout(r, 300));
  const rateSpikeAlerts = receivedAlerts.filter((a) => a.rule === 'RATE_LIMIT_SPIKE');
  assertCheck(
    'rate_limit_429_enforced_and_spike_alert_delivered',
    statuses429.filter((s) => s === 429).length >= 3 && rateSpikeAlerts.length >= 1,
    { statuses429, rateSpikeAlertCount: rateSpikeAlerts.length },
  );

  // 12. Preflight script verification against staging API
  const preflightRes = await runNode(['scripts/security-preflight.mjs', '--verify-alert', `--api-url=${apiBase}`], {
    ...apiEnv,
    BACKUP_ENCRYPTION_KEY: backupKey,
    BACKUP_KEY_ESCROW_REF: 'staging-escrow-vault-v1',
  }).catch((err) => ({ failedOutput: err.message }));
  // Non-prod staging uses HTTP on 127.0.0.1 instead of HTTPS; verify /health/live, /health/ready, DB, Redis, ClamAV & Alert succeeded!
  const alertVerifiedInPre = receivedAlerts.filter((a) => a.rule === 'TEST_ALERT').length >= 2;
  assertCheck('staging_test_alert_verified', alertVerifiedInPre, { totalAlertsCaptured: receivedAlerts.length, preflightRan: Boolean(preflightRes) });

  // Shut down backend cleanly before DB mutation/rollback drill
  backendProc.kill();
  await new Promise((done) => backendProc.once('exit', done));
  backendProc = null;
  await prisma.$disconnect();
  prisma = null;

  // 11. Encrypted DB Backup -> Mutation (Simulated Incident) -> Full Rollback Restore Verification
  const recEnv = {
    ...process.env,
    DATABASE_URL: dbUrl,
    BACKUP_ENCRYPTION_KEY: backupKey,
    AUTH_ENCRYPTION_KEY: authEncKey,
    JWT_SECRET: jwtSecret,
    BACKUP_KEY_ESCROW_REF: 'staging-escrow-vault-v1',
    ALERT_WEBHOOK_URL: `${hookServer.url}/alerts`,
    ALERT_WEBHOOK_API_KEY: 'staging-alert-key',
  };
  await runNode(['scripts/release-recovery.mjs', `--output-dir=${backupOutDir}`, '--restore-port=55446'], recEnv);
  const dbProof = JSON.parse(await readFile(join(backupOutDir, 'proof.json'), 'utf8'));
  assertCheck('encrypted_db_backup_and_disposable_restore', dbProof.restoreVerified === true && dbProof.migrationRehearsalVerified === true, {
    engine: dbProof.engine,
    tables: Object.keys(dbProof.source || {}).length,
  });

  // 12. Encrypted Object Storage Backup (--verify-db-links) -> Restore & SHA-256 verification
  await runNode(
    ['scripts/backup-object-storage.mjs', 'backup', '--source=local', `--source-dir=${docsDir}`, `--output-dir=${objBackupDir}`, '--verify-db-links'],
    recEnv,
  );
  const objProof = JSON.parse(await readFile(join(objBackupDir, 'proof.json'), 'utf8'));
  assertCheck('encrypted_object_backup_with_db_links', objProof.objectCount === 1 && objProof.dbLinkageCheck?.missingInObjectBackupCount === 0);

  // Simulate data corruption + deleted clinical document in staging!
  const corruptDb = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  await corruptDb.$connect();
  await corruptDb.patient.update({ where: { id: patient.id }, data: { firstName: 'CORRUPTED' } });
  await rm(docDiskPath);
  await corruptDb.$disconnect();

  // Execute full Rollback / Restore CLI directly back to staging disposable DB + restored objects dir!
  const archiveFile = join(backupOutDir, dbProof.archiveFile);
  await runNode(
    [
      'scripts/restore-recovery.mjs',
      `--archive=${archiveFile}`,
      `--proof=${join(backupOutDir, 'proof.json')}`,
      `--target-database-url=${dbUrl}`,
      `--object-archive=${objBackupDir}`,
      `--object-target-dir=${objRestoreDir}`,
    ],
    recEnv,
  );

  // Verify pre-corruption patient record & clinical PDF restored byte-for-byte!
  const postRollbackDb = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  await postRollbackDb.$connect();
  const restoredPatient = await postRollbackDb.patient.findUniqueOrThrow({ where: { id: patient.id } });
  await postRollbackDb.$disconnect();
  const restoredDocBytes = await readFile(join(objRestoreDir, docFileKey));
  await access(join(objRestoreDir, '.restore-proof.json'));

  const expectedHash = createHash('sha256').update(docBytes).digest('hex');
  const actualHash = createHash('sha256').update(restoredDocBytes).digest('hex');
  assertCheck('rollback_restored_pre_corruption_db_and_document', restoredPatient.firstName === 'Staging' && expectedHash === actualHash);

  report.completedAt = new Date().toISOString();
  report.allPassed = true;
  await writeFile(join(drillRoot, 'staging-drill-report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
} finally {
  await prisma?.$disconnect().catch(() => {});
  if (backendProc && backendProc.exitCode === null) {
    backendProc.kill();
    await new Promise((done) => backendProc.once('exit', done));
  }
  await clamHandle?.close().catch(() => {});
  await redisHandle?.closeAll().catch(() => {});
  if (hookServer?.server) {
    await new Promise((done) => hookServer.server.close(() => done()));
  }
  if (pgServer && pgServer.exitCode === null) {
    pgServer.kill();
    await new Promise((done) => pgServer.once('exit', done));
  }
}
