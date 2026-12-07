-- Add canonical sorted surfaceKey column for database-level deduplication of active COMPLETED conditions.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

ALTER TABLE "OdontogramCondition"
  ADD COLUMN IF NOT EXISTS "surfaceKey" TEXT NOT NULL DEFAULT 'WHOLE';

UPDATE "OdontogramCondition" c
SET "surfaceKey" = COALESCE(
  (
    SELECT string_agg(part, '|' ORDER BY part)
    FROM (
      SELECT DISTINCT UPPER(TRIM(s)) AS part
      FROM unnest(c."surfaces") AS s
      WHERE TRIM(s) <> ''
    ) parts
  ),
  'WHOLE'
);

-- Preserve history: if any legacy duplicates exist for active COMPLETED conditions on the same tooth/surfaces/code,
-- archive older copies instead of deleting clinical records before creating the partial unique index.
WITH ranked AS (
  SELECT
    "id",
    ROW_NUMBER() OVER (
      PARTITION BY "clinicId", "odontogramId", "toothNumber", "conditionCode", "surfaceKey"
      ORDER BY "diagnosedAt" DESC, "updatedAt" DESC, "id" DESC
    ) AS rn
  FROM "OdontogramCondition"
  WHERE "clinicalState" = 'COMPLETED' AND "status" = 'ACTIVE'
)
UPDATE "OdontogramCondition"
SET "status" = 'ARCHIVED'
WHERE "id" IN (SELECT "id" FROM ranked WHERE rn > 1);

CREATE UNIQUE INDEX IF NOT EXISTS "OdontogramCondition_active_completed_unique_idx"
ON "OdontogramCondition" ("clinicId", "odontogramId", "toothNumber", "conditionCode", "surfaceKey")
WHERE ("clinicalState" = 'COMPLETED' AND "status" = 'ACTIVE');

COMMIT;
