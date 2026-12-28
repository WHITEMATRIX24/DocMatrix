-- Safe normalization and clinic-scoped uniqueness enforcement for InventoryItem SKUs.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

-- 1. Normalize SKU values (strip unnecessary whitespace and standardize uppercase).
--    If a legacy row has an empty/whitespace-only SKU, assign a deterministic placeholder.
UPDATE "InventoryItem"
SET "sku" = COALESCE(
  NULLIF(UPPER(REGEXP_REPLACE(BTRIM("sku"), '\s+', '', 'g')), ''),
  'SKU-' || UPPER(SUBSTRING(REPLACE("id", '-', ''), 1, 8))
);

-- 2. Safely resolve any pre-existing duplicate SKUs within the same clinic before creating unique index.
--    Canonical winner per (clinicId, sku): highest totalStock, then earliest createdAt, then lowest id.
--    - Empty/unused duplicates (0 stock, 0 batches, 0 InventoryMovement records) are deleted safely.
--    - Duplicates carrying stock, batches, or historical movements retain all records with a unique -DUP-n SKU.
DO $$
DECLARE
  dup RECORD;
  candidate_sku TEXT;
  suffix_num INTEGER;
  has_batches BOOLEAN;
  has_movements BOOLEAN;
BEGIN
  FOR dup IN
    WITH ranked AS (
      SELECT
        "id",
        "clinicId",
        "sku",
        "totalStock",
        ROW_NUMBER() OVER (
          PARTITION BY "clinicId", "sku"
          ORDER BY "totalStock" DESC, "createdAt" ASC, "id" ASC
        ) AS rn
      FROM "InventoryItem"
    )
    SELECT "id", "clinicId", "sku", "totalStock"
    FROM ranked
    WHERE rn > 1
    ORDER BY "clinicId", "sku", "id"
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM "InventoryBatch" WHERE "clinicId" = dup."clinicId" AND "itemId" = dup."id"
    ) INTO has_batches;

    SELECT EXISTS (
      SELECT 1 FROM "InventoryMovement" WHERE "clinicId" = dup."clinicId" AND "itemId" = dup."id"
    ) INTO has_movements;

    IF COALESCE(dup."totalStock", 0) = 0 AND NOT has_batches AND NOT has_movements THEN
      DELETE FROM "InventoryItem"
      WHERE "clinicId" = dup."clinicId" AND "id" = dup."id";
    ELSE
      suffix_num := 1;
      candidate_sku := dup."sku" || '-DUP-' || suffix_num;
      WHILE EXISTS (
        SELECT 1 FROM "InventoryItem"
        WHERE "clinicId" = dup."clinicId" AND "sku" = candidate_sku
      ) LOOP
        suffix_num := suffix_num + 1;
        candidate_sku := dup."sku" || '-DUP-' || suffix_num;
      END LOOP;

      UPDATE "InventoryItem"
      SET "sku" = candidate_sku
      WHERE "clinicId" = dup."clinicId" AND "id" = dup."id";
    END IF;
  END LOOP;
END $$;

-- 3. Replace non-unique SKU index with clinic-scoped unique index.
DROP INDEX IF EXISTS "InventoryItem_clinicId_sku_idx";
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryItem_clinicId_sku_key" ON "InventoryItem"("clinicId", "sku");

-- 4. Automatically normalize and validate SKU consistency on every direct SQL/Prisma write.
CREATE OR REPLACE FUNCTION normalize_inventory_item_sku()
RETURNS TRIGGER AS $$
BEGIN
  NEW."sku" := UPPER(REGEXP_REPLACE(BTRIM(COALESCE(NEW."sku", '')), '\s+', '', 'g'));
  IF LENGTH(NEW."sku") = 0 THEN
    RAISE EXCEPTION 'Inventory item SKU cannot be blank.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_inventory_item_normalize_sku ON "InventoryItem";
CREATE TRIGGER trg_inventory_item_normalize_sku
BEFORE INSERT OR UPDATE OF "sku" ON "InventoryItem"
FOR EACH ROW
EXECUTE FUNCTION normalize_inventory_item_sku();

COMMIT;
