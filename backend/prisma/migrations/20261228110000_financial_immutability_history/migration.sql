-- Financial record immutability (no permanent deletion) and append-only financial change history.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "ExpenseStatus" AS ENUM ('ACTIVE', 'VOID');

-- CreateEnum
CREATE TYPE "FinancialEntityType" AS ENUM ('INVOICE', 'PAYMENT', 'REFUND', 'EXPENSE', 'TARIFF');

-- CreateEnum
CREATE TYPE "FinancialChangeAction" AS ENUM ('CREATED', 'UPDATED', 'ISSUED', 'VOIDED', 'PAYMENT_RECORDED', 'REFUND_ISSUED', 'DEACTIVATED', 'REACTIVATED');

-- AlterTable
ALTER TABLE "ServiceTariff"
ADD COLUMN "archivedAt" TIMESTAMPTZ(6),
ADD COLUMN "archivedById" TEXT,
ADD COLUMN "archivedByName" TEXT,
ADD COLUMN "archiveReason" TEXT;

-- AlterTable
ALTER TABLE "Expense"
ADD COLUMN "status" "ExpenseStatus" NOT NULL DEFAULT 'ACTIVE',
ADD COLUMN "voidedAt" TIMESTAMPTZ(6),
ADD COLUMN "voidedById" TEXT,
ADD COLUMN "voidedByName" TEXT,
ADD COLUMN "voidReason" TEXT;

-- CreateIndex
CREATE INDEX "Expense_clinicId_status_date_idx" ON "Expense"("clinicId", "status", "date");

-- CreateTable
CREATE TABLE "FinancialChangeHistory" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "entityType" "FinancialEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "entityReference" TEXT,
    "action" "FinancialChangeAction" NOT NULL,
    "previousValues" JSONB,
    "newValues" JSONB,
    "reason" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "actorRole" TEXT,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FinancialChangeHistory_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "FinancialChangeHistory_clinicId_createdAt_idx" ON "FinancialChangeHistory"("clinicId", "createdAt");

-- CreateIndex
CREATE INDEX "FinancialChangeHistory_entity_idx" ON "FinancialChangeHistory"("clinicId", "entityType", "entityId", "createdAt");

-- AddForeignKey
ALTER TABLE "FinancialChangeHistory" ADD CONSTRAINT "FinancialChangeHistory_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Financial audit history is strictly append-only.
CREATE FUNCTION protect_financial_change_history() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'Financial change history is append only';
END $$;
CREATE TRIGGER financial_change_history_immutable BEFORE UPDATE OR DELETE ON "FinancialChangeHistory" FOR EACH ROW EXECUTE FUNCTION protect_financial_change_history();
