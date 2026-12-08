import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { accessSync, constants } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { rootCertificates } from 'node:tls';

export const MAGIC_DB_PGDUMP = 'DMXB1';
export const MAGIC_DB_LOGICAL = 'DMXB2';
export const MAGIC_OBJ_BLOB = 'DMXO1';

export function sanitizeSecretText(input) {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/\b((?:https?|postgres(?:ql)?|rediss?|amqp):\/\/)([^\s/@]*:[^\s/@]*|[^:\s/@]+)@/gi, '$1[REDACTED]@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9\-._~+/]+=*/gi, '$1 [REDACTED]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED_JWT]')
    .replace(/\bAKIA[A-Z0-9]{16}\b/g, '[REDACTED_KEY]');
}

export function safeEndpoint(rawUrl) {
  if (!rawUrl || !String(rawUrl).trim()) return 'unconfigured';
  try {
    const parsed = new URL(String(rawUrl).trim());
    return `${parsed.protocol}//${parsed.hostname}${parsed.port ? `:${parsed.port}` : ''}${parsed.pathname === '/' ? '' : parsed.pathname}`;
  } catch {
    return 'invalid-url';
  }
}

export function sha256Hex(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

export function validateBackupKey(env = process.env, { allowEphemeralTestKey = false } = {}) {
  let keyHex = env.BACKUP_ENCRYPTION_KEY?.trim() || '';
  let ephemeral = false;

  if (!keyHex) {
    if (!allowEphemeralTestKey) {
      throw new Error(
        'BACKUP_ENCRYPTION_KEY is missing. Retrieve the escrowed 64-hex key from external key custody (never auto-write recovery keys beside DATABASE_URL). Pass --ephemeral-test-key only for disposable local drills.',
      );
    }
    keyHex = randomBytes(32).toString('hex');
    ephemeral = true;
  }

  if (!/^[a-f0-9]{64}$/i.test(keyHex)) {
    throw new Error('BACKUP_ENCRYPTION_KEY must be 32 random bytes encoded as 64 hexadecimal characters.');
  }

  const key = Buffer.from(keyHex, 'hex');
  if (new Set(key).size < 16) {
    throw new Error('BACKUP_ENCRYPTION_KEY failed minimum entropy check (weak/repetitive bytes rejected).');
  }

  const authKey = env.AUTH_ENCRYPTION_KEY?.trim() || '';
  const jwtSecret = env.JWT_SECRET?.trim() || '';
  if (authKey && keyHex.toLowerCase() === authKey.toLowerCase()) {
    throw new Error('Independent key custody violation: BACKUP_ENCRYPTION_KEY must differ from AUTH_ENCRYPTION_KEY.');
  }
  if (jwtSecret && keyHex.toLowerCase() === jwtSecret.toLowerCase()) {
    throw new Error('Independent key custody violation: BACKUP_ENCRYPTION_KEY must differ from JWT_SECRET.');
  }

  return {
    key,
    keyFingerprint: sha256Hex(key).slice(0, 16),
    ephemeral,
    escrowReferenceConfigured: Boolean(env.BACKUP_KEY_ESCROW_REF?.trim()),
    escrowReference: env.BACKUP_KEY_ESCROW_REF?.trim() || null,
  };
}

export function encryptEnvelope(magic, plaintext, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('AES-256-GCM encryption requires a 32-byte key.');
  }
  const magicBuf = Buffer.from(magic, 'ascii');
  if (magicBuf.length !== 5) {
    throw new Error(`Invalid envelope magic length: ${magic}`);
  }
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(magicBuf);
  const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return Buffer.concat([magicBuf, iv, authTag, ciphertext]);
}

export function decryptEnvelope(expectedMagics, encryptedBuffer, key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) {
    throw new Error('AES-256-GCM decryption requires a 32-byte key.');
  }
  const magics = Array.isArray(expectedMagics) ? expectedMagics : [expectedMagics];
  if (encryptedBuffer.length < 33) {
    throw new Error('Encrypted archive is truncated or corrupt.');
  }
  const magicBuf = encryptedBuffer.subarray(0, 5);
  const magic = magicBuf.toString('ascii');
  if (!magics.includes(magic)) {
    throw new Error(`Unexpected encrypted archive header "${magic}" (expected ${magics.join(' or ')}).`);
  }
  const iv = encryptedBuffer.subarray(5, 17);
  const authTag = encryptedBuffer.subarray(17, 33);
  const ciphertext = encryptedBuffer.subarray(33);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(authTag);
  try {
    decipher.setAAD(magicBuf);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { magic, plaintext };
  } catch {
    // Support legacy DMXB1 archives encrypted without explicit AAD.
    if (magic === MAGIC_DB_PGDUMP) {
      const legacyDecipher = createDecipheriv('aes-256-gcm', key, iv);
      legacyDecipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([legacyDecipher.update(ciphertext), legacyDecipher.final()]);
      return { magic, plaintext };
    }
    throw new Error('Encrypted archive integrity/authentication verification failed (wrong key or tampered ciphertext).');
  }
}

function isExecutable(filePath) {
  try {
    accessSync(filePath, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

export async function discoverPostgresTools(env = process.env) {
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const searchDirs = [];
  if (env.POSTGRES_BIN?.trim()) searchDirs.push(env.POSTGRES_BIN.trim());

  if (process.platform === 'win32') {
    for (const ver of ['18', '17', '16', '15']) {
      searchDirs.push(`C:/Program Files/PostgreSQL/${ver}/bin`);
    }
  } else {
    for (const ver of ['18', '17', '16', '15']) {
      searchDirs.push(`/usr/lib/postgresql/${ver}/bin`);
    }
    searchDirs.push('/usr/local/bin', '/usr/bin');
  }

  for (const pathPart of (env.PATH || '').split(process.platform === 'win32' ? ';' : ':')) {
    if (pathPart.trim()) searchDirs.push(pathPart.trim());
  }

  let embeddedBinDir = null;
  try {
    const pkgName = `@embedded-postgres/${process.platform === 'win32' ? 'windows' : process.platform}-${process.arch}`;
    const embedded = await import(pkgName);
    if (embedded?.postgres) {
      embeddedBinDir = resolve(embedded.postgres, '..');
      searchDirs.push(embeddedBinDir);
    }
  } catch {
    // embedded-postgres optional outside backend devDependencies
  }

  const findTool = (name) => {
    const file = `${name}${suffix}`;
    for (const dir of searchDirs) {
      const candidate = join(dir, file);
      if (isExecutable(candidate)) return candidate;
    }
    return null;
  };

  return {
    pgDump: findTool('pg_dump'),
    pgRestore: findTool('pg_restore'),
    psql: findTool('psql'),
    initdb: findTool('initdb'),
    postgres: findTool('postgres'),
    embeddedBinDir,
  };
}

export async function buildPgClientConfig(databaseUrl, caFileDir) {
  const source = new URL(databaseUrl);
  const sslMode = source.searchParams.get('sslmode') || '';
  const isLoopback = ['127.0.0.1', 'localhost', '::1'].includes(source.hostname);

  let ssl = false;
  let caFile = null;
  if (sslMode === 'disable' || (isLoopback && !sslMode)) {
    ssl = false;
  } else {
    const ca = rootCertificates.join('\n');
    if (caFileDir) {
      await mkdir(caFileDir, { recursive: true });
      caFile = join(caFileDir, 'root-certificates.pem');
      await writeFile(caFile, ca);
    }
    ssl = { ca, rejectUnauthorized: true };
  }

  return {
    host: source.hostname,
    port: Number(source.port || 5432),
    user: decodeURIComponent(source.username),
    password: decodeURIComponent(source.password),
    database: decodeURIComponent(source.pathname.slice(1) || 'postgres'),
    schema: source.searchParams.get('schema') || 'public',
    ssl,
    sslMode: ssl ? sslMode || 'verify-full' : 'disable',
    caFile,
  };
}

export async function collectTableFingerprints(client, schema = 'public') {
  const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
  const tables = (
    await client.query(
      'SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename',
      [schema],
    )
  ).rows;
  const result = {};
  for (const { tablename } of tables) {
    const row = (
      await client.query(
        `SELECT count(*)::int AS count, md5(COALESCE(string_agg(md5(row_to_json(t)::text), '' ORDER BY md5(row_to_json(t)::text)), '')) AS digest FROM ${quoteIdent(schema)}.${quoteIdent(tablename)} t`,
      )
    ).rows[0];
    result[tablename] = row;
  }
  return result;
}

/**
 * Exports a transactionally consistent, ordered JSON snapshot across all schema
 * tables under REPEATABLE READ READ ONLY when native pg_dump is unavailable.
 */
export async function exportLogicalSnapshot(client, schema = 'public') {
  const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;
  const tablesRes = await client.query(
    'SELECT tablename FROM pg_tables WHERE schemaname = $1 ORDER BY tablename',
    [schema],
  );
  const fkRes = await client.query(
    `
    SELECT DISTINCT
      tc.table_name AS child_table,
      ccu.table_name AS parent_table
    FROM information_schema.table_constraints tc
    JOIN information_schema.constraint_column_usage ccu
      ON tc.constraint_name = ccu.constraint_name
      AND tc.constraint_schema = ccu.constraint_schema
    WHERE tc.constraint_type = 'FOREIGN KEY'
      AND tc.table_schema = $1
      AND ccu.table_schema = $1
    `,
    [schema],
  );

  const allTableNames = tablesRes.rows.map((r) => r.tablename);
  const parentsMap = new Map(allTableNames.map((t) => [t, new Set()]));
  for (const row of fkRes.rows) {
    if (row.child_table !== row.parent_table && parentsMap.has(row.child_table)) {
      parentsMap.get(row.child_table).add(row.parent_table);
    }
  }

  // Kahn's topological sort so parent tables restore before children.
  const ordered = [];
  const remaining = new Set(allTableNames);
  while (remaining.size > 0) {
    const batch = [];
    for (const table of remaining) {
      const parents = parentsMap.get(table) || new Set();
      const unsatisfied = [...parents].some((p) => remaining.has(p));
      if (!unsatisfied) batch.push(table);
    }
    if (batch.length === 0) {
      batch.push(...[...remaining].sort());
    } else {
      batch.sort();
    }
    for (const table of batch) {
      ordered.push(table);
      remaining.delete(table);
    }
  }

  const columnsMeta = await client.query(
    `SELECT table_name, column_name, data_type, udt_name
     FROM information_schema.columns
     WHERE table_schema = $1
     ORDER BY table_name, ordinal_position`,
    [schema],
  );
  const columnsByTable = {};
  for (const col of columnsMeta.rows) {
    if (!columnsByTable[col.table_name]) columnsByTable[col.table_name] = [];
    columnsByTable[col.table_name].push({
      name: col.column_name,
      dataType: col.data_type,
      udtName: col.udt_name,
    });
  }

  const sequencesListRes = await client.query(
    `SELECT sequencename
     FROM pg_sequences
     WHERE schemaname = $1
     ORDER BY sequencename`,
    [schema],
  );
  const sequences = [];
  for (const { sequencename } of sequencesListRes.rows) {
    const seqState = (
      await client.query(`SELECT last_value::text AS last_value, is_called FROM ${quoteIdent(schema)}.${quoteIdent(sequencename)}`)
    ).rows[0];
    sequences.push({
      sequencename,
      last_value: seqState?.last_value || '1',
      is_called: Boolean(seqState?.is_called),
    });
  }

  const tablesData = {};
  for (const tableName of ordered) {
    const cols = columnsByTable[tableName] || [];
    if (cols.length === 0) {
      tablesData[tableName] = [];
      continue;
    }
    const rowsRes = await client.query(
      `SELECT COALESCE(json_agg(t), '[]'::json) AS rows FROM ${quoteIdent(schema)}.${quoteIdent(tableName)} t`,
    );
    tablesData[tableName] = rowsRes.rows[0]?.rows || [];
  }

  const fingerprints = await collectTableFingerprints(client, schema);
  return {
    format: 'docmatrix-logical-snapshot-v1',
    createdAt: new Date().toISOString(),
    schema,
    serverVersion: (await client.query('SHOW server_version')).rows[0].server_version,
    tableOrder: ordered,
    columnsByTable,
    sequences,
    tablesData,
    fingerprints,
  };
}

/**
 * Restores a verified logical snapshot into a target PostgreSQL schema cleanly.
 * Assumes schema migrations (Prisma tables/triggers/enums) have already been deployed
 * onto the disposable/target database.
 */
export async function restoreLogicalSnapshot(targetClient, snapshot) {
  const schema = snapshot.schema || 'public';
  const quoteIdent = (name) => `"${String(name).replaceAll('"', '""')}"`;

  await targetClient.query(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema)}`);
  await targetClient.query(`SET search_path TO ${quoteIdent(schema)}, public`);
  await targetClient.query("SET TIME ZONE 'UTC'");

  const allTablesToTruncate = snapshot.tableOrder;
  if (allTablesToTruncate.length > 0) {
    const truncateList = allTablesToTruncate
      .map((t) => `${quoteIdent(schema)}.${quoteIdent(t)}`)
      .join(', ');
    await targetClient.query(`TRUNCATE TABLE ${truncateList} RESTART IDENTITY CASCADE`);
  }

  await targetClient.query('BEGIN');
  try {
    // Allow restoring immutable/trigger-protected tables cleanly during recovery
    // when connecting as the disposable cluster owner.
    try {
      await targetClient.query("SET LOCAL session_replication_role = 'replica'");
    } catch {
      // Non-superuser fallback relies on topological tableOrder below.
    }

    for (const tableName of snapshot.tableOrder) {
      const rows = snapshot.tablesData[tableName] || [];
      if (rows.length === 0) continue;

      const cols = snapshot.columnsByTable[tableName] || [];
      const colNames = cols.map((c) => c.name);
      const colListSql = colNames.map(quoteIdent).join(', ');
      const colJsonRecordCols = cols
        .map((c) => {
          const castType = c.dataType === 'USER-DEFINED'
            ? quoteIdent(schema) + '.' + quoteIdent(c.udtName)
            : c.dataType === 'ARRAY'
              ? (c.udtName.startsWith('_') ? `${c.udtName.slice(1)}[]` : 'text[]')
              : c.udtName;
          return `${quoteIdent(c.name)} ${castType}`;
        })
        .join(', ');

      // Batch in chunks of 200 rows to bound parameter/payload sizes.
      for (let i = 0; i < rows.length; i += 200) {
        const chunk = rows.slice(i, i + 200);
        await targetClient.query(
          `INSERT INTO ${quoteIdent(schema)}.${quoteIdent(tableName)} (${colListSql})
           SELECT ${colListSql}
           FROM json_to_recordset($1::json) AS r(${colJsonRecordCols})`,
          [JSON.stringify(chunk)],
        );
      }
    }

    for (const seq of snapshot.sequences || []) {
      const fqSeq = `${quoteIdent(schema)}.${quoteIdent(seq.sequencename)}`;
      await targetClient.query('SELECT setval($1::regclass, $2::bigint, $3::boolean)', [
        fqSeq,
        Number(seq.last_value || 1),
        Boolean(seq.is_called),
      ]);
    }

    await targetClient.query('COMMIT');
  } catch (err) {
    await targetClient.query('ROLLBACK').catch(() => {});
    throw err;
  }

  return collectTableFingerprints(targetClient, schema);
}

export async function spawnDisposablePostgres({
  initdbPath,
  postgresPath,
  dataDir,
  port,
  user = 'release_restore',
  password,
  logFile,
}) {
  const pwFile = join(dataDir, '..', `pw-${Date.now()}.tmp`);
  await mkdir(resolve(dataDir, '..'), { recursive: true, mode: 0o700 });
  await writeFile(pwFile, password);

  const runCmd = (command, args) =>
    new Promise((done, fail) => {
      const child = spawn(command, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      child.stdout.on('data', (c) => { out += c; });
      child.stderr.on('data', (c) => { out += c; });
      child.once('error', fail);
      child.once('exit', async (code) => {
        if (logFile) await writeFile(logFile, out, { flag: 'a' }).catch(() => {});
        if (code === 0) done(out);
        else fail(new Error(`PostgreSQL tool (${command.split(/[\\/]/).pop()}) exited with ${code}`));
      });
    });

  try {
    await runCmd(initdbPath, [
      '-D',
      dataDir,
      '-U',
      user,
      '--auth=scram-sha-256',
      `--pwfile=${pwFile}`,
      '--encoding=UTF8',
      '--locale=C',
    ]);
  } finally {
    await unlink(pwFile).catch(() => {});
  }

  const server = spawn(postgresPath, ['-D', dataDir, '-p', String(port), '-h', '127.0.0.1'], {
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });

  await new Promise((done, fail) => {
    let stderrBuf = '';
    const timeout = setTimeout(() => fail(new Error('Disposable PostgreSQL startup timed out')), 30000);
    server.once('error', (err) => {
      clearTimeout(timeout);
      fail(err);
    });
    server.once('exit', (code) => {
      clearTimeout(timeout);
      fail(new Error(`Disposable PostgreSQL exited ${code}: ${sanitizeSecretText(stderrBuf.slice(-400))}`));
    });
    server.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString();
      if (stderrBuf.includes('database system is ready to accept connections')) {
        clearTimeout(timeout);
        done();
      }
    });
  });

  return server;
}

export async function sendRecoveryAlert({ rule, severity, title, summary, metadata = {} }, env = process.env) {
  const rawUrl = env.ALERT_WEBHOOK_URL?.trim();
  if (!rawUrl) return { sent: false, reason: 'ALERT_WEBHOOK_URL unconfigured' };
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) throw new Error('Alert webhook URL contains credentials');
    if (env.NODE_ENV === 'production' && parsed.protocol !== 'https:') throw new Error('HTTPS required');

    const response = await fetch(parsed, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
      headers: {
        'Content-Type': 'application/json',
        ...(env.ALERT_WEBHOOK_API_KEY?.trim() ? { Authorization: `Bearer ${env.ALERT_WEBHOOK_API_KEY.trim()}` } : {}),
      },
      body: JSON.stringify({
        timestamp: new Date().toISOString(),
        service: 'docmatrix-recovery',
        environment: env.NODE_ENV || 'development',
        rule,
        severity,
        title: sanitizeSecretText(title),
        summary: sanitizeSecretText(summary),
        text: `[${severity.toUpperCase()}] [${rule}] ${sanitizeSecretText(title)}: ${sanitizeSecretText(summary)}`,
        metadata,
      }),
    });
    return { sent: response.ok, statusCode: response.status };
  } catch (err) {
    return { sent: false, reason: sanitizeSecretText(err?.message || 'Alert delivery failed') };
  }
}
