import { Prisma, type StaffRole } from '@prisma/client';

export const PRIMARY_BRANCH_NAME = 'Main Branch';

/**
 * Returns the clinic's primary branch, creating "Main Branch" when it has none.
 * Safe to call concurrently: the insert ignores a conflict and is then re-read.
 */
export async function ensurePrimaryBranch(tx: Prisma.TransactionClient, clinicId: string) {
  const where = { clinicId, isPrimary: true };
  const existing = await tx.branch.findFirst({ where });
  if (existing) return existing;
  const clinic = await tx.clinic.findUnique({
    where: { id: clinicId },
    select: { address: true, city: true, state: true, postalCode: true, phone: true },
  });
  await tx.branch.createMany({
    data: [{
      clinicId, name: PRIMARY_BRANCH_NAME, isPrimary: true,
      address: clinic?.address ?? null, city: clinic?.city ?? null, state: clinic?.state ?? null,
      postalCode: clinic?.postalCode ?? null, phone: clinic?.phone ?? null,
    }],
    skipDuplicates: true,
  });
  return tx.branch.findFirstOrThrow({ where });
}

/**
 * Locks these staff rows until the transaction ends. Rows are locked in id order so
 * that requests naming the same two people cannot deadlock.
 */
export function lockStaff(tx: Prisma.TransactionClient, clinicId: string, ids: string[]) {
  return tx.$queryRaw<{ id: string; role: StaffRole; branchId: string | null; isActive: boolean }[]>`
    SELECT "id", "role", "branchId", "isActive" FROM "User"
    WHERE "clinicId" = ${clinicId} AND "id" IN (${Prisma.join(ids)})
    ORDER BY "id" FOR NO KEY UPDATE`;
}

/**
 * Locks a branch of this clinic until the transaction ends, so that staff cannot
 * be assigned to it while it is being deactivated (and the reverse).
 */
export async function lockBranch(tx: Prisma.TransactionClient, clinicId: string, branchId: string, mode: 'SHARE' | 'UPDATE') {
  const rows = mode === 'SHARE'
    ? await tx.$queryRaw<{ id: string; isActive: boolean; isPrimary: boolean }[]>`
        SELECT "id", "isActive", "isPrimary" FROM "Branch" WHERE "id" = ${branchId} AND "clinicId" = ${clinicId} FOR SHARE`
    : await tx.$queryRaw<{ id: string; isActive: boolean; isPrimary: boolean }[]>`
        SELECT "id", "isActive", "isPrimary" FROM "Branch" WHERE "id" = ${branchId} AND "clinicId" = ${clinicId} FOR UPDATE`;
  return rows[0] ?? null;
}
