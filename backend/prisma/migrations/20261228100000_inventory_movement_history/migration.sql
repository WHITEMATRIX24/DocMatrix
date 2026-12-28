-- Permanent Stock Movement History ledger and append-only protection.
SET LOCAL lock_timeout = '5s';

-- CreateEnum
CREATE TYPE "InventoryMovementType" AS ENUM ('OPENING', 'RECEIPT', 'ADJUSTMENT', 'BATCH_EDIT', 'DEDUCTION');

-- CreateTable
CREATE TABLE "InventoryMovement" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "itemSku" TEXT NOT NULL,
    "itemName" TEXT NOT NULL,
    "unit" TEXT NOT NULL,
    "batchId" TEXT,
    "batchNumber" TEXT NOT NULL,
    "movementType" "InventoryMovementType" NOT NULL,
    "previousQty" INTEGER NOT NULL,
    "quantityDelta" INTEGER NOT NULL,
    "newQty" INTEGER NOT NULL,
    "itemPreviousQty" INTEGER,
    "itemNewQty" INTEGER,
    "reason" TEXT NOT NULL,
    "actorId" TEXT,
    "actorName" TEXT NOT NULL,
    "actorRole" TEXT,
    "referenceId" TEXT,
    "referenceType" TEXT,
    "metadata" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "InventoryMovement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "InventoryMovement_clinicId_createdAt_idx" ON "InventoryMovement"("clinicId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_clinicId_itemId_createdAt_idx" ON "InventoryMovement"("clinicId", "itemId", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_clinicId_movementType_createdAt_idx" ON "InventoryMovement"("clinicId", "movementType", "createdAt");

-- CreateIndex
CREATE INDEX "InventoryMovement_clinicId_batchNumber_idx" ON "InventoryMovement"("clinicId", "batchNumber");

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Ensure stock movement history rows cannot be edited or deleted once recorded.
CREATE FUNCTION protect_inventory_movement() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  RAISE EXCEPTION 'Inventory movement history is append only';
END $$;
CREATE TRIGGER inventory_movement_immutable BEFORE UPDATE OR DELETE ON "InventoryMovement" FOR EACH ROW EXECUTE FUNCTION protect_inventory_movement();
