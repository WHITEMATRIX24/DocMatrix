// Capacity & Concurrency Benchmark Harness (Section 7 Workload Profile)
// Workload weights:
//   40% patient search & history (/patients, /patients/:id, /appointments?patientId=...)
//   25% calendar (/appointments)
//   15% clinical notes & prescriptions (/clinical-notes, /prescriptions)
//   10% billing & inventory (/billing/invoices, /inventory/items)
//   10% reports & health/metrics (/reports/summary, /health/metrics)
// Default SLA thresholds (disposable/staging): ordinary API p95 < 750ms, errorRate < 1%, 0 cross-tenant leaks.
import EmbeddedPostgres from 'embedded-postgres';
import { PrismaClient } from '@prisma/client';
import bcrypt from 'bcryptjs';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const argVal = (name, fallback) => {
  const prefix = `--${name}=`;
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : fallback;
};

const isolated = args.includes('--isolated') || !argVal('base-url', '');
const baseUrlArg = argVal('base-url', '');
const tiers = (argVal('tiers', '10,50,100') || '10,50')
  .split(',')
  .map((s) => parseInt(s.trim(), 10))
  .filter((n) => Number.isInteger(n) && n > 0 && n <= 1000);
const requestsPerUser = Math.max(2, parseInt(argVal('requests-per-user', '6'), 10) || 6);
const p95LimitMs = Math.max(50, parseInt(argVal('p95-limit-ms', '750'), 10) || 750);
const maxErrorPercent = Number(argVal('max-error-percent', '1')) || 1;

function percentile(sorted, pct) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((pct / 100) * sorted.length) - 1));
  return Math.round(sorted[idx] * 100) / 100;
}

function buildWeightedOperations(patientId) {
  // 20 slots matching 40% / 25% / 15% / 10% / 10%
  return [
    // 40% Patient / search / history (8/20)
    { group: 'patient', path: '/patients' },
    { group: 'patient', path: `/patients/${patientId}` },
    { group: 'patient', path: `/appointments?patientId=${patientId}` },
    { group: 'patient', path: '/patients?search=Capacity' },
    { group: 'patient', path: '/patients' },
    { group: 'patient', path: `/patients/${patientId}` },
    { group: 'patient', path: `/appointments?patientId=${patientId}` },
    { group: 'patient', path: '/patients?alertsOnly=false' },
    // 25% Calendar (5/20)
    { group: 'calendar', path: '/appointments' },
    { group: 'calendar', path: '/appointments' },
    { group: 'calendar', path: '/appointments' },
    { group: 'calendar', path: '/appointments' },
    { group: 'calendar', path: '/appointments' },
    // 15% Notes / Rx / Clinical (3/20)
    { group: 'clinical', path: '/clinical-notes' },
    { group: 'clinical', path: '/prescriptions' },
    { group: 'clinical', path: '/clinical-notes' },
    // 10% Billing / Stock (2/20)
    { group: 'billing_stock', path: '/billing/invoices' },
    { group: 'billing_stock', path: '/inventory/items' },
    // 10% Reports / Health & Metrics (2/20)
    { group: 'reports', path: '/reports/summary' },
    { group: 'reports', path: '/reports/follow-ups' },
  ];
}

async function runTier({ apiBase, tokenA, tokenB, patientAId, concurrency, metricsToken }) {
  const ops = buildWeightedOperations(patientAId);
  const latencies = [];
  let errorCount = 0;
  let totalRequests = 0;
  let crossTenantLeaks = 0;
  const tierStart = performance.now();

  const workers = Array.from({ length: concurrency }, async (_, workerIdx) => {
    for (let r = 0; r < requestsPerUser; r++) {
      const op = ops[(workerIdx + r) % ops.length];
      const reqStart = performance.now();
      totalRequests += 1;
      try {
        const res = await fetch(`${apiBase}${op.path}`, {
          headers: {
            Authorization: `Bearer ${tokenA}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(10000),
        });
        await res.arrayBuffer();
        const elapsed = performance.now() - reqStart;
        latencies.push(elapsed);
        if (res.status >= 500 || (res.status >= 400 && res.status !== 404)) {
          errorCount += 1;
        }
      } catch {
        latencies.push(performance.now() - reqStart);
        errorCount += 1;
      }
    }

    // Cross-tenant isolation verification inside concurrent traffic
    if (tokenB && patientAId && workerIdx % 5 === 0) {
      const leakResp = await fetch(`${apiBase}/patients/${patientAId}`, {
        headers: { Authorization: `Bearer ${tokenB}`, Accept: 'application/json' },
        signal: AbortSignal.timeout(5000),
      }).catch(() => null);
      if (leakResp && leakResp.status === 200) {
        crossTenantLeaks += 1;
      }
    }
  });

  await Promise.all(workers);
  const wallMs = Math.max(1, performance.now() - tierStart);
  const sorted = [...latencies].sort((a, b) => a - b);
  const errorRatePercent = Math.round(((errorCount / Math.max(1, totalRequests)) * 100) * 100) / 100;

  let serverMetrics = null;
  try {
    const metricsRes = await fetch(`${apiBase}/health/metrics`, {
      headers: metricsToken ? { Authorization: `Bearer ${metricsToken}` } : undefined,
      signal: AbortSignal.timeout(5000),
    });
    if (metricsRes.ok) serverMetrics = await metricsRes.json();
  } catch {}

  return {
    concurrency,
    requestsPerUser,
    totalRequests,
    durationMs: Math.round(wallMs),
    throughputRps: Math.round((totalRequests / (wallMs / 1000)) * 100) / 100,
    errorCount,
    errorRatePercent,
    crossTenantLeaks,
    latencyMs: {
      p50: percentile(sorted, 50),
      p95: percentile(sorted, 95),
      p99: percentile(sorted, 99),
      max: sorted.length ? Math.round(sorted[sorted.length - 1] * 100) / 100 : 0,
    },
    serverTelemetry: serverMetrics
      ? {
          rssMb: Math.round((serverMetrics.memory.rssBytes / (1024 * 1024)) * 10) / 10,
          heapUsedMb: Math.round((serverMetrics.memory.heapUsedBytes / (1024 * 1024)) * 10) / 10,
          eventLoopDelayP95Ms: serverMetrics.eventLoopDelayMs?.p95 ?? 0,
        }
      : null,
  };
}

let pgServer;
let backendProc;
let prisma;
const capRoot = isolated ? resolve('.verification', `capacity-bench-${Date.now()}`) : null;

function runNode(nodeArgs, env) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, nodeArgs, { cwd: process.cwd(), env, windowsHide: true, stdio: 'inherit' });
    child.once('error', fail);
    child.once('exit', (code) => (code === 0 ? done() : fail(new Error(`Command ${nodeArgs.join(' ')} exited ${code}`))));
  });
}

try {
  let apiBase = baseUrlArg.replace(/\/+$/, '');
  let tokenA = argVal('token', process.env.CAPACITY_TOKEN_A || '');
  let tokenB = argVal('token-b', process.env.CAPACITY_TOKEN_B || '');
  let patientAId = argVal('patient-id', process.env.CAPACITY_PATIENT_ID || '');

  if (isolated) {
    const dbDir = join(capRoot, 'pg-data');
    const docsDir = join(capRoot, 'storage');
    await mkdir(dbDir, { recursive: true });
    await mkdir(docsDir, { recursive: true });

    const pgPort = 55447;
    const pgPass = randomBytes(24).toString('hex');
    const dbUrl = `postgresql://batch_security:${pgPass}@127.0.0.1:${pgPort}/postgres?schema=public&connection_limit=20&pool_timeout=15&connect_timeout=10`;
    const jwtSecret = randomBytes(32).toString('hex');

    const pg = new EmbeddedPostgres({
      databaseDir: dbDir,
      port: pgPort,
      user: 'batch_security',
      password: pgPass,
      persistent: true,
      createPostgresUser: false,
      autoRehydrateSymlinks: true,
      initdbFlags: ['--encoding=UTF8'],
      postgresFlags: ['-h', '127.0.0.1'],
    });
    await pg.initialise();
    const binaries = await import(`@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`);
    pgServer = spawn(binaries.postgres, ['-D', dbDir, '-p', String(pgPort), '-h', '127.0.0.1'], {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    await new Promise((done, fail) => {
      const t = setTimeout(() => fail(new Error('Capacity benchmark PostgreSQL boot timeout')), 30000);
      pgServer.stderr.on('data', (c) => {
        if (c.toString().includes('database system is ready to accept connections')) {
          clearTimeout(t);
          done();
        }
      });
      pgServer.once('error', fail);
      pgServer.once('exit', (c) => {
        clearTimeout(t);
        fail(new Error(`PostgreSQL exited ${c}`));
      });
    });

    const baseEnv = { ...process.env, DATABASE_URL: dbUrl, JWT_SECRET: jwtSecret };
    await runNode(['node_modules/prisma/build/index.js', 'migrate', 'deploy'], baseEnv);

    prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
    await prisma.$connect();

    const passHash = await bcrypt.hash('CapBench#2026!', 6);
    const clinicA = await prisma.clinic.create({
      data: { name: 'Capacity Clinic A', slug: `cap-a-${randomUUID().slice(0, 6)}`, phone: '000', email: 'cap-a@example.test', status: 'ACTIVE' },
    });
    const clinicB = await prisma.clinic.create({
      data: { name: 'Capacity Clinic B', slug: `cap-b-${randomUUID().slice(0, 6)}`, phone: '001', email: 'cap-b@example.test', status: 'ACTIVE' },
    });

    const emailA = `cap-a-${randomUUID().slice(0, 6)}@example.test`;
    const emailB = `cap-b-${randomUUID().slice(0, 6)}@example.test`;
    const adminA = await prisma.user.create({
      data: { clinicId: clinicA.id, email: emailA, fullName: 'Cap Admin A', passwordHash: passHash, role: 'ORGANIZATION_ADMIN', emailVerifiedAt: new Date() },
    });
    await prisma.user.create({
      data: { clinicId: clinicB.id, email: emailB, fullName: 'Cap Admin B', passwordHash: passHash, role: 'ORGANIZATION_ADMIN', emailVerifiedAt: new Date() },
    });

    const patientA = await prisma.patient.create({
      data: { clinicId: clinicA.id, patientCode: 'CAP-A-1', firstName: 'Capacity', lastName: 'PatientA', dateOfBirth: new Date('1990-01-01'), mobile: '9990001111' },
    });
    patientAId = patientA.id;
    await prisma.appointment.create({
      data: {
        clinicId: clinicA.id,
        patientId: patientA.id,
        doctorId: adminA.id,
        startTime: new Date('2030-02-01T09:00:00Z'),
        endTime: new Date('2030-02-01T09:30:00Z'),
        durationMinutes: 30,
        status: 'SCHEDULED',
      },
    });
    await prisma.clinicalNote.create({
      data: {
        clinicId: clinicA.id,
        patientId: patientA.id,
        doctorId: adminA.id,
        noteNumber: 'CN-CAP-1',
        chiefComplaint: 'Routine capacity checkup',
        primaryDiagnosis: 'Routine capacity checkup',
      },
    });
    await prisma.inventoryItem.create({
      data: {
        clinicId: clinicA.id,
        name: 'Capacity Latex Gloves',
        sku: 'CAP-GLV-01',
        category: 'Consumables',
        unit: 'box',
        totalStock: 25,
        reorderLevel: 5,
      },
    });

    const apiPort = 3101;
    apiBase = `http://127.0.0.1:${apiPort}`;
    const benchMetricsToken = randomBytes(32).toString('hex');
    let logs = '';
    backendProc = spawn(process.execPath, ['dist/main.js'], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: 'staging',
        APP_ENV: 'staging',
        DATABASE_ENV: 'staging',
        PORT: String(apiPort),
        DATABASE_URL: dbUrl,
        JWT_SECRET: jwtSecret,
        AUTH_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
        METRICS_BEARER_TOKEN: benchMetricsToken,
        RATE_LIMIT_STORE: 'memory',
        THROTTLE_LIMIT: '100000',
        THROTTLE_AUTH_LIMIT: '1000',
        STORAGE_LOCAL_DIR: docsDir,
      },
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    backendProc.stdout.on('data', (c) => { logs += c; });
    backendProc.stderr.on('data', (c) => { logs += c; });

    let booted = false;
    for (let i = 0; i < 60; i++) {
      if (backendProc.exitCode !== null) {
        throw new Error(`Capacity benchmark backend exited ${backendProc.exitCode}: ${logs}`);
      }
      try {
        const res = await fetch(`${apiBase}/health/live`);
        if (res.ok) { booted = true; break; }
      } catch {}
      await new Promise((r) => setTimeout(r, 250));
    }
    if (!booted) throw new Error(`Backend boot timeout: ${logs}`);

    const loginUser = async (email) => {
      const res = await fetch(`${apiBase}/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password: 'CapBench#2026!' }),
      });
      if (!res.ok) throw new Error(`Benchmark login failed (${res.status}): ${await res.text()}`);
      const json = await res.json();
      return json.token;
    };

    tokenA = await loginUser(emailA);
    tokenB = await loginUser(emailB);
  } else if (!apiBase || !tokenA || !patientAId) {
    throw new Error('Remote mode requires --base-url=..., --token=..., and --patient-id=...');
  }

  const tierResults = [];
  for (const concurrency of tiers) {
    const res = await runTier({ apiBase, tokenA, tokenB, patientAId, concurrency, metricsToken: typeof benchMetricsToken === 'string' ? benchMetricsToken : '' });
    tierResults.push(res);
  }

  const summary = {
    executedAt: new Date().toISOString(),
    targetMode: isolated ? 'disposable-local-benchmark' : 'remote-staging-benchmark',
    workloadProfile: {
      patientAndHistoryPercent: 40,
      calendarPercent: 25,
      clinicalNotesAndRxPercent: 15,
      billingAndStockPercent: 10,
      reportsAndObservabilityPercent: 10,
    },
    thresholds: { p95LimitMs, maxErrorPercent, crossTenantLeaksAllowed: 0 },
    tiers: tierResults,
    note: isolated
      ? 'Local single-node disposable PostgreSQL benchmark; run with --base-url=<staging> --tiers=10,50,100,500 against staging cloud dependencies for capacity sign-off.'
      : 'Staging capacity benchmark.',
  };

  console.log(JSON.stringify(summary, null, 2));

  const failed = tierResults.some(
    (t) =>
      t.latencyMs.p95 > p95LimitMs ||
      t.errorRatePercent > maxErrorPercent ||
      t.crossTenantLeaks > 0,
  );
  if (failed) {
    throw new Error('Capacity SLA threshold failed for one or more concurrency tiers.');
  }
} finally {
  if (backendProc && backendProc.exitCode === null) {
    const exited = new Promise((r) => backendProc.once('exit', r));
    backendProc.kill();
    await exited;
  }
  await prisma?.$disconnect().catch(() => {});
  if (pgServer && pgServer.exitCode === null) {
    const exited = new Promise((r) => pgServer.once('exit', r));
    pgServer.kill();
    await exited;
  }
  if (capRoot) await rm(capRoot, { recursive: true, force: true }).catch(() => {});
}
