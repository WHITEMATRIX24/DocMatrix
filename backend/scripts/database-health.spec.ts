import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  computeEquivalentMigrationChecksums,
  migrationChecksumMatches,
} from './database-health.mjs';

const sha256 = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');

describe('database-health migration checksum normalization', () => {
  it('matches identical SQL across LF and CRLF line endings', () => {
    const lfSql = 'CREATE TABLE "Example" (\n  "id" TEXT NOT NULL\n);\n';
    const crlfSql = 'CREATE TABLE "Example" (\r\n  "id" TEXT NOT NULL\r\n);\r\n';
    const lfChecksum = sha256(lfSql);
    const crlfChecksum = sha256(crlfSql);

    expect(lfChecksum).not.toBe(crlfChecksum);
    expect(migrationChecksumMatches(Buffer.from(crlfSql, 'utf8'), lfChecksum)).toBe(true);
    expect(migrationChecksumMatches(Buffer.from(lfSql, 'utf8'), crlfChecksum)).toBe(true);

    const hashes = computeEquivalentMigrationChecksums(Buffer.from(crlfSql, 'utf8'));
    expect(hashes.raw).toBe(crlfChecksum);
    expect(hashes.lf).toBe(lfChecksum);
    expect(hashes.crlf).toBe(crlfChecksum);
  });

  it('rejects genuine SQL content modifications', () => {
    const originalSql = 'ALTER TABLE "Patient" ADD COLUMN "notes" TEXT;\n';
    const modifiedSql = 'ALTER TABLE "Patient" ADD COLUMN "notes" VARCHAR(255);\n';
    const originalChecksum = sha256(originalSql);

    expect(migrationChecksumMatches(Buffer.from(modifiedSql, 'utf8'), originalChecksum)).toBe(false);
    expect(
      migrationChecksumMatches(
        Buffer.from(modifiedSql.replace(/\n/g, '\r\n'), 'utf8'),
        originalChecksum,
      ),
    ).toBe(false);
  });

  it('handles empty migration files accurately', () => {
    const emptyBuf = Buffer.alloc(0);
    const emptySha = sha256(emptyBuf);
    const nonEmptySha = sha256('-- non-empty\n');

    expect(migrationChecksumMatches(emptyBuf, emptySha)).toBe(true);
    expect(migrationChecksumMatches(emptyBuf, nonEmptySha)).toBe(false);
    expect(migrationChecksumMatches(emptyBuf, '')).toBe(false);
  });

  it('remains compatible with existing verified Consent migration checksums', async () => {
    const workflowPath = fileURLToPath(
      new URL('../prisma/migrations/20261201130000_consent_workflow/migration.sql', import.meta.url),
    );
    const provenancePath = fileURLToPath(
      new URL('../prisma/migrations/20261202090000_consent_provenance/migration.sql', import.meta.url),
    );

    const workflowSql = await readFile(workflowPath);
    const provenanceSql = await readFile(provenancePath);

    expect(
      migrationChecksumMatches(
        workflowSql,
        'f8900eb87971a5e6e45584c0430e3701580920f62a7a81bebff21752dbae15a4',
      ),
    ).toBe(true);
    expect(
      migrationChecksumMatches(
        provenanceSql,
        'e2b99d0dbed396134c7c80140592fa59a7de098f130848b6634057019ccebd29',
      ),
    ).toBe(true);
  });
});
