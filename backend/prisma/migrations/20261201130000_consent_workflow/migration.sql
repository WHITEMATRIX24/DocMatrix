-- Add the procedure consent workflow without rewriting historical consent evidence.
-- Existing Signed / Pending / Declined / Revoked rows deliberately keep their
-- statuses, signatures, timestamps, wording and hashes. Do not infer new patient
-- acceptance or dentist verification from legacy statuses.
-- The new status default applies only to future inserts that omit status.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

-- Only the documented legacy default is upgraded; unexpected defaults require review.
DO $status_default$
DECLARE existing_default TEXT;
BEGIN
  SELECT column_default INTO existing_default FROM information_schema.columns
  WHERE table_schema=current_schema() AND table_name='PatientConsent' AND column_name='status';
  IF existing_default IS NULL OR existing_default NOT IN ('''Signed''::text', '''PENDING_SIGNATURE''::text') THEN
    RAISE EXCEPTION 'Unexpected consent status default';
  END IF;
END $status_default$;

-- AlterTable
ALTER TABLE "PatientConsent" ADD COLUMN IF NOT EXISTS "appointmentId" TEXT,
ADD COLUMN IF NOT EXISTS "cancelledAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "cancelledReason" TEXT,
ADD COLUMN IF NOT EXISTS "consentContentSnapshot" JSONB,
ADD COLUMN IF NOT EXISTS "consultationId" TEXT,
ADD COLUMN IF NOT EXISTS "declinedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "declinedReason" TEXT,
ADD COLUMN IF NOT EXISTS "dentistSignature" TEXT,
ADD COLUMN IF NOT EXISTS "dentistVerifiedBy" TEXT,
ADD COLUMN IF NOT EXISTS "doctorId" TEXT,
ADD COLUMN IF NOT EXISTS "doctorName" TEXT,
ADD COLUMN IF NOT EXISTS "documentVersion" INTEGER NOT NULL DEFAULT 1,
ADD COLUMN IF NOT EXISTS "expiresAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "guardianAuthorized" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "guardianName" TEXT,
ADD COLUMN IF NOT EXISTS "guardianRelationship" TEXT,
ADD COLUMN IF NOT EXISTS "guardianSignature" TEXT,
ADD COLUMN IF NOT EXISTS "guardianSignedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "patientAccepted" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN IF NOT EXISTS "patientSignature" TEXT,
ADD COLUMN IF NOT EXISTS "patientSignatureMethod" TEXT,
ADD COLUMN IF NOT EXISTS "patientSignedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "procedureName" TEXT,
ADD COLUMN IF NOT EXISTS "replacesConsentId" TEXT,
ADD COLUMN IF NOT EXISTS "templateId" TEXT,
ADD COLUMN IF NOT EXISTS "templateVersion" INTEGER,
ADD COLUMN IF NOT EXISTS "toothNumber" TEXT,
ADD COLUMN IF NOT EXISTS "treatmentArea" TEXT,
ADD COLUMN IF NOT EXISTS "treatmentPlanId" TEXT,
ADD COLUMN IF NOT EXISTS "verifiedAt" TIMESTAMP(3),
ALTER COLUMN "status" SET DEFAULT 'PENDING_SIGNATURE';

-- CreateTable
CREATE TABLE IF NOT EXISTS "ConsentTemplate" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "procedureType" TEXT NOT NULL,
    "procedureCategory" TEXT NOT NULL DEFAULT 'Oral Surgery',
    "requiresConsent" BOOLEAN NOT NULL DEFAULT true,
    "guardianRequiredForMinors" BOOLEAN NOT NULL DEFAULT true,
    "description" TEXT,
    "purpose" TEXT,
    "benefits" TEXT,
    "risks" TEXT,
    "alternatives" TEXT,
    "refusalConsequences" TEXT,
    "postProcedureInstructions" TEXT,
    "patientDeclaration" TEXT,
    "dentistDeclaration" TEXT,
    "content" JSONB,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "isReviewed" BOOLEAN NOT NULL DEFAULT false,
    "reviewedBy" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ConsentTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ConsentTemplate_clinicId_procedureType_isActive_idx" ON "ConsentTemplate"("clinicId", "procedureType", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ConsentTemplate_id_clinicId_key" ON "ConsentTemplate"("id", "clinicId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PatientConsent_clinicId_appointmentId_idx" ON "PatientConsent"("clinicId", "appointmentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PatientConsent_clinicId_procedureName_idx" ON "PatientConsent"("clinicId", "procedureName");

-- AddForeignKey
DO $add_constraint$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"ConsentTemplate"'::regclass AND conname='ConsentTemplate_clinicId_fkey') THEN
    ALTER TABLE "ConsentTemplate" ADD CONSTRAINT "ConsentTemplate_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $add_constraint$;

-- AddForeignKey
DO $add_constraint$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"PatientConsent"'::regclass AND conname='PatientConsent_appointmentId_fkey') THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $add_constraint$;

-- AddForeignKey
DO $add_constraint$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"PatientConsent"'::regclass AND conname='PatientConsent_treatmentPlanId_fkey') THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_treatmentPlanId_fkey" FOREIGN KEY ("treatmentPlanId") REFERENCES "TreatmentPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $add_constraint$;

-- AddForeignKey
DO $add_constraint$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid='"PatientConsent"'::regclass AND conname='PatientConsent_templateId_fkey') THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ConsentTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $add_constraint$;


-- Reject unexpected existing definitions instead of silently recording a match.
DO $verify$
DECLARE expected RECORD; actual RECORD;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('ConsentTemplate', 'id', 'text', 'NO', NULL, NULL),
    ('ConsentTemplate', 'clinicId', 'text', 'NO', NULL, NULL),
    ('ConsentTemplate', 'title', 'text', 'NO', NULL, NULL),
    ('ConsentTemplate', 'procedureType', 'text', 'NO', NULL, NULL),
    ('ConsentTemplate', 'procedureCategory', 'text', 'NO', '''Oral Surgery''::text', NULL),
    ('ConsentTemplate', 'requiresConsent', 'bool', 'NO', 'true', NULL),
    ('ConsentTemplate', 'guardianRequiredForMinors', 'bool', 'NO', 'true', NULL),
    ('ConsentTemplate', 'description', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'purpose', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'benefits', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'risks', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'alternatives', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'refusalConsequences', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'postProcedureInstructions', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'patientDeclaration', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'dentistDeclaration', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'content', 'jsonb', 'YES', NULL, NULL),
    ('ConsentTemplate', 'version', 'int4', 'NO', '1', NULL),
    ('ConsentTemplate', 'isActive', 'bool', 'NO', 'true', NULL),
    ('ConsentTemplate', 'isReviewed', 'bool', 'NO', 'false', NULL),
    ('ConsentTemplate', 'reviewedBy', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'reviewedAt', 'timestamp', 'YES', NULL, 3),
    ('ConsentTemplate', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP', 3),
    ('ConsentTemplate', 'updatedAt', 'timestamp', 'NO', NULL, 3),
    ('PatientConsent', 'id', 'text', 'NO', NULL, NULL),
    ('PatientConsent', 'clinicId', 'text', 'NO', NULL, NULL),
    ('PatientConsent', 'patientId', 'text', 'NO', NULL, NULL),
    ('PatientConsent', 'consentType', 'text', 'NO', NULL, NULL),
    ('PatientConsent', 'status', 'text', 'NO', '''PENDING_SIGNATURE''::text', NULL),
    ('PatientConsent', 'dateRecorded', 'timestamp', 'NO', 'CURRENT_TIMESTAMP', 3),
    ('PatientConsent', 'recordedBy', 'text', 'NO', NULL, NULL),
    ('PatientConsent', 'documentRef', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'notes', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'witnessName', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'signatureData', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'createdAt', 'timestamp', 'NO', 'CURRENT_TIMESTAMP', 3),
    ('PatientConsent', 'updatedAt', 'timestamp', 'NO', NULL, 3),
    ('PatientConsent', 'evidenceHash', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'revokedAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'consentText', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'appointmentId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'cancelledAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'cancelledReason', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'consentContentSnapshot', 'jsonb', 'YES', NULL, NULL),
    ('PatientConsent', 'consultationId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'declinedAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'declinedReason', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'dentistSignature', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'dentistVerifiedBy', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'doctorId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'doctorName', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'documentVersion', 'int4', 'NO', '1', NULL),
    ('PatientConsent', 'expiresAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'guardianAuthorized', 'bool', 'NO', 'false', NULL),
    ('PatientConsent', 'guardianName', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'guardianRelationship', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'guardianSignature', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'guardianSignedAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'patientAccepted', 'bool', 'NO', 'false', NULL),
    ('PatientConsent', 'patientSignature', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'patientSignatureMethod', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'patientSignedAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'procedureName', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'replacesConsentId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'templateId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'templateVersion', 'int4', 'YES', NULL, NULL),
    ('PatientConsent', 'toothNumber', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'treatmentArea', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'treatmentPlanId', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'verifiedAt', 'timestamp', 'YES', NULL, 3)
  ) AS spec(table_name, column_name, udt_name, is_nullable, column_default, datetime_precision)
  LOOP
    SELECT c.udt_name, c.is_nullable, c.column_default, c.datetime_precision INTO actual
    FROM information_schema.columns c WHERE c.table_schema = current_schema()
      AND c.table_name = expected.table_name AND c.column_name = expected.column_name;
    IF NOT FOUND OR actual.udt_name IS DISTINCT FROM expected.udt_name
      OR actual.is_nullable IS DISTINCT FROM expected.is_nullable
      OR actual.column_default IS DISTINCT FROM expected.column_default
      OR actual.datetime_precision IS DISTINCT FROM expected.datetime_precision THEN
      RAISE EXCEPTION 'Consent schema mismatch: %.%', expected.table_name, expected.column_name;
    END IF;
  END LOOP;
END $verify$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"ConsentTemplate"'::regclass AND conname = 'ConsentTemplate_clinicId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("clinicId") REFERENCES "Clinic"(id) ON UPDATE CASCADE ON DELETE RESTRICT' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: ConsentTemplate_clinicId_fkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"ConsentTemplate"'::regclass AND conname = 'ConsentTemplate_pkey';
  IF definition IS DISTINCT FROM 'PRIMARY KEY (id)' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: ConsentTemplate_pkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_appointmentId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("appointmentId") REFERENCES "Appointment"(id) ON UPDATE CASCADE ON DELETE SET NULL' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_appointmentId_fkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_clinicId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("clinicId") REFERENCES "Clinic"(id) ON UPDATE CASCADE ON DELETE RESTRICT' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_clinicId_fkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_patientId_clinicId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"(id, "clinicId") ON UPDATE CASCADE ON DELETE RESTRICT' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_patientId_clinicId_fkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_pkey';
  IF definition IS DISTINCT FROM 'PRIMARY KEY (id)' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_pkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_templateId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("templateId") REFERENCES "ConsentTemplate"(id) ON UPDATE CASCADE ON DELETE SET NULL' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_templateId_fkey ';
  END IF;
END $constraint$;

DO $constraint$
DECLARE definition TEXT; valid BOOLEAN; deferred BOOLEAN;
BEGIN
  SELECT pg_get_constraintdef(oid), convalidated, condeferrable INTO definition, valid, deferred
  FROM pg_constraint WHERE conrelid = '"PatientConsent"'::regclass AND conname = 'PatientConsent_treatmentPlanId_fkey';
  IF definition IS DISTINCT FROM 'FOREIGN KEY ("treatmentPlanId") REFERENCES "TreatmentPlan"(id) ON UPDATE CASCADE ON DELETE SET NULL' OR valid IS DISTINCT FROM true OR deferred IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'Unexpected consent constraint: PatientConsent_treatmentPlanId_fkey ';
  END IF;
END $constraint$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='ConsentTemplate_clinicId_procedureType_isActive_idx'
      AND ix.indrelid='"ConsentTemplate"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM false
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['clinicId', 'procedureType', 'isActive']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: ConsentTemplate_clinicId_procedureType_isActive_idx ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='ConsentTemplate_id_clinicId_key'
      AND ix.indrelid='"ConsentTemplate"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM true
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['id', 'clinicId']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: ConsentTemplate_id_clinicId_key ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='ConsentTemplate_pkey'
      AND ix.indrelid='"ConsentTemplate"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM true
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['id']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: ConsentTemplate_pkey ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_clinicId_appointmentId_idx'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM false
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['clinicId', 'appointmentId']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_clinicId_appointmentId_idx ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_clinicId_patientId_idx'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM false
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['clinicId', 'patientId']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_clinicId_patientId_idx ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_clinicId_procedureName_idx'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM false
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['clinicId', 'procedureName']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_clinicId_procedureName_idx ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_clinicId_status_idx'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM false
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['clinicId', 'status']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_clinicId_status_idx ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_id_clinicId_key'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM true
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['id', 'clinicId']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_id_clinicId_key ';
  END IF;
END $index$;

DO $index$
DECLARE actual RECORD;
BEGIN
  SELECT ix.indisunique, ix.indisvalid, ix.indpred IS NULL AS unfiltered, am.amname,
    ARRAY(SELECT a.attname::text FROM unnest(ix.indkey) WITH ORDINALITY k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid=ix.indrelid AND a.attnum=k.attnum ORDER BY k.ord) AS columns
  INTO actual FROM pg_index ix JOIN pg_class c ON c.oid=ix.indexrelid
    JOIN pg_namespace n ON n.oid=c.relnamespace JOIN pg_am am ON am.oid=c.relam
    WHERE n.nspname=current_schema() AND c.relname='PatientConsent_pkey'
      AND ix.indrelid='"PatientConsent"'::regclass;
  IF NOT FOUND OR actual.indisunique IS DISTINCT FROM true
    OR actual.indisvalid IS DISTINCT FROM true OR actual.unfiltered IS DISTINCT FROM true
    OR actual.amname IS DISTINCT FROM 'btree' OR actual.columns IS DISTINCT FROM ARRAY['id']::text[] THEN
    RAISE EXCEPTION 'Unexpected consent index: PatientConsent_pkey ';
  END IF;
END $index$;

COMMIT;
