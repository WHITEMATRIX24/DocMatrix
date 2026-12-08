-- Reconcile ConsentTemplate model and PatientConsent workflow columns
-- idempotently so both clean disaster-recovery restores and pre-existing databases converge.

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

-- AlterTable
ALTER TABLE "PatientConsent"
ADD COLUMN IF NOT EXISTS "appointmentId" TEXT,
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

-- CreateIndex
CREATE INDEX IF NOT EXISTS "ConsentTemplate_clinicId_procedureType_isActive_idx" ON "ConsentTemplate"("clinicId", "procedureType", "isActive");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ConsentTemplate_id_clinicId_key" ON "ConsentTemplate"("id", "clinicId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PatientConsent_clinicId_appointmentId_idx" ON "PatientConsent"("clinicId", "appointmentId");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "PatientConsent_clinicId_procedureName_idx" ON "PatientConsent"("clinicId", "procedureName");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ConsentTemplate_clinicId_fkey' AND conrelid = '"ConsentTemplate"'::regclass) THEN
    ALTER TABLE "ConsentTemplate" ADD CONSTRAINT "ConsentTemplate_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PatientConsent_appointmentId_fkey' AND conrelid = '"PatientConsent"'::regclass) THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PatientConsent_treatmentPlanId_fkey' AND conrelid = '"PatientConsent"'::regclass) THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_treatmentPlanId_fkey" FOREIGN KEY ("treatmentPlanId") REFERENCES "TreatmentPlan"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'PatientConsent_templateId_fkey' AND conrelid = '"PatientConsent"'::regclass) THEN
    ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ConsentTemplate"("id") ON DELETE SET NULL ON UPDATE CASCADE;
  END IF;
END $$;
