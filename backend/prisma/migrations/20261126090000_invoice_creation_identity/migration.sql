ALTER TABLE "Invoice" ADD COLUMN "creationKey" TEXT, ADD COLUMN "creationFingerprint" TEXT;
CREATE UNIQUE INDEX "Invoice_clinicId_creationKey_key" ON "Invoice"("clinicId", "creationKey");
