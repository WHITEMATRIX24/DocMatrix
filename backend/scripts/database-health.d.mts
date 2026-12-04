export interface EquivalentMigrationChecksums {
  raw: string;
  lf: string;
  crlf: string;
}

export function computeEquivalentMigrationChecksums(
  sql: string | Buffer | Uint8Array,
): EquivalentMigrationChecksums;

export function migrationChecksumMatches(
  sql: string | Buffer | Uint8Array,
  expectedChecksum: string | null | undefined,
): boolean;
