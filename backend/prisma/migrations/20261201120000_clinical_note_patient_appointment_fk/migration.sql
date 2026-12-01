-- Strengthen ClinicalNote -> Appointment foreign key to enforce both clinicId and patientId at the DB engine level
ALTER TABLE "ClinicalNote" DROP CONSTRAINT IF EXISTS "ClinicalNote_appointmentId_clinicId_fkey";

ALTER TABLE "ClinicalNote"
  ADD CONSTRAINT "ClinicalNote_appointmentId_patientId_clinicId_fkey"
  FOREIGN KEY ("appointmentId", "patientId", "clinicId")
  REFERENCES "Appointment"("id", "patientId", "clinicId")
  ON DELETE RESTRICT ON UPDATE CASCADE;
