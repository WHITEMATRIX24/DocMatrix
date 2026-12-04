-- Forward-only idempotent migration to add the 8 consent provenance columns
-- without modifying 20261202120000_reconcile_consent_template_schema or existing consent data.
BEGIN;
SET LOCAL lock_timeout = '10s';
SET LOCAL statement_timeout = '2min';

ALTER TABLE "ConsentTemplate"
  ADD COLUMN IF NOT EXISTS "anesthesiaInfo" TEXT,
  ADD COLUMN IF NOT EXISTS "approvedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "approvedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "isApproved" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "sourceReference" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceUrl" TEXT;

ALTER TABLE "PatientConsent"
  ADD COLUMN IF NOT EXISTS "documentPath" TEXT,
  ADD COLUMN IF NOT EXISTS "sourceReference" TEXT;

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
    ('ConsentTemplate', 'anesthesiaInfo', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'approvedAt', 'timestamp', 'YES', NULL, 3),
    ('ConsentTemplate', 'approvedBy', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'isApproved', 'bool', 'NO', 'false', NULL),
    ('ConsentTemplate', 'sourceReference', 'text', 'YES', NULL, NULL),
    ('ConsentTemplate', 'sourceUrl', 'text', 'YES', NULL, NULL),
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
    ('PatientConsent', 'verifiedAt', 'timestamp', 'YES', NULL, 3),
    ('PatientConsent', 'documentPath', 'text', 'YES', NULL, NULL),
    ('PatientConsent', 'sourceReference', 'text', 'YES', NULL, NULL)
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

COMMIT;
