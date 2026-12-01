-- Drop legacy single-column foreign key on ClinicalNote.appointmentId
ALTER TABLE "ClinicalNote" DROP CONSTRAINT IF EXISTS "ClinicalNote_appointmentId_fkey";

-- Enforce compound tenant-safe foreign key (allows NULL appointmentId via MATCH SIMPLE, restricts non-null to same clinic)
ALTER TABLE "ClinicalNote"
  ADD CONSTRAINT "ClinicalNote_appointmentId_clinicId_fkey"
  FOREIGN KEY ("appointmentId", "clinicId")
  REFERENCES "Appointment"("id", "clinicId")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- Index for appointment-scoped clinical note lookups
CREATE INDEX IF NOT EXISTS "ClinicalNote_clinicId_appointmentId_idx"
  ON "ClinicalNote"("clinicId", "appointmentId");
