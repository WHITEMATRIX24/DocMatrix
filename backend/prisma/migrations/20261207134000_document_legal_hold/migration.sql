-- AlterTable
ALTER TABLE "PatientDocument"
ADD COLUMN "legalHold" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "legalHoldReason" TEXT,
ADD COLUMN "legalHoldById" TEXT,
ADD COLUMN "legalHoldAt" TIMESTAMP(3);
