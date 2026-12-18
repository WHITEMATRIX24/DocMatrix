-- Prisma sends this file as one script, which PostgreSQL runs as a single transaction:
-- any failure leaves nothing behind. Do not add BEGIN/COMMIT (Prisma then reports only
-- "current transaction is aborted" instead of the real error) or statements that cannot
-- run inside a transaction.
-- Fail quickly instead of queueing every request behind a lock on "User".
SET LOCAL lock_timeout = '5s';

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "branchId" TEXT;

-- CreateTable
CREATE TABLE "Branch" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "address" TEXT,
    "city" TEXT,
    "state" TEXT,
    "postalCode" TEXT,
    "phone" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Branch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Branch_clinicId_name_key" ON "Branch"("clinicId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "Branch_id_clinicId_key" ON "Branch"("id", "clinicId");

-- CreateIndex
CREATE INDEX "User_clinicId_branchId_idx" ON "User"("clinicId", "branchId");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_branchId_clinicId_fkey" FOREIGN KEY ("branchId", "clinicId") REFERENCES "Branch"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Branch" ADD CONSTRAINT "Branch_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- One primary branch per clinic.
CREATE UNIQUE INDEX "Branch_clinicId_primary_key" ON "Branch"("clinicId") WHERE "isPrimary";

-- The compound foreign key is skipped when clinicId is NULL, so forbid that case.
ALTER TABLE "User" ADD CONSTRAINT "User_branch_requires_clinic" CHECK ("branchId" IS NULL OR "clinicId" IS NOT NULL);

-- Backfill: every existing clinic gets a Main Branch built from its address.
INSERT INTO "Branch" ("id", "clinicId", "name", "address", "city", "state", "postalCode", "phone", "isPrimary", "isActive", "createdAt", "updatedAt")
SELECT gen_random_uuid()::text, "id", 'Main Branch', "address", "city", "state", "postalCode", "phone", true, true, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
FROM "Clinic";

-- Existing clinic staff, including inactive accounts, move to it. Organization
-- Admins stay organization-wide. "updatedAt" is deliberately left unchanged.
UPDATE "User" AS u
SET "branchId" = b."id"
FROM "Branch" AS b
WHERE b."clinicId" = u."clinicId" AND b."isPrimary"
  AND u."role" <> 'ORGANIZATION_ADMIN' AND u."isPlatformAdmin" = false;
