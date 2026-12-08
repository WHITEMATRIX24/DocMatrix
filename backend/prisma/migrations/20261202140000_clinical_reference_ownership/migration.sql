BEGIN;

LOCK TABLE "PatientConsent", "TreatmentPlan", "ClinicalNote", "Appointment", "Prescription" IN SHARE ROW EXCLUSIVE MODE;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "PatientConsent" child WHERE child."appointmentId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "Appointment" parent WHERE parent.id=child."appointmentId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'PatientConsent.appointmentId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "PatientConsent" child WHERE child."treatmentPlanId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "TreatmentPlan" parent WHERE parent.id=child."treatmentPlanId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'PatientConsent.treatmentPlanId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "PatientConsent" child WHERE child."consultationId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "ClinicalNote" parent WHERE parent.id=child."consultationId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'PatientConsent.consultationId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "TreatmentPlan" child WHERE child."appointmentId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "Appointment" parent WHERE parent.id=child."appointmentId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'TreatmentPlan.appointmentId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "TreatmentPlan" child WHERE child."clinicalNoteId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "ClinicalNote" parent WHERE parent.id=child."clinicalNoteId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'TreatmentPlan.clinicalNoteId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM "Prescription" child WHERE child."clinicalNoteId" IS NOT NULL AND NOT EXISTS
   (SELECT 1 FROM "ClinicalNote" parent WHERE parent.id=child."clinicalNoteId" AND parent."patientId"=child."patientId" AND parent."clinicId"=child."clinicId"))
 THEN RAISE EXCEPTION 'Prescription.clinicalNoteId ownership preflight failed. No records changed; resolve invalid legacy references through an audited process.'; END IF;
END $$;

CREATE UNIQUE INDEX "ClinicalNote_id_patientId_clinicId_key" ON "ClinicalNote" ("id", "patientId", "clinicId");

ALTER TABLE "PatientConsent" DROP CONSTRAINT "PatientConsent_appointmentId_fkey";

ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_appointmentId_patientId_clinicId_fkey" FOREIGN KEY ("appointmentId", "patientId", "clinicId") REFERENCES "Appointment" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PatientConsent" DROP CONSTRAINT "PatientConsent_treatmentPlanId_fkey";

ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_treatmentPlanId_patientId_clinicId_fkey" FOREIGN KEY ("treatmentPlanId", "patientId", "clinicId") REFERENCES "TreatmentPlan" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PatientConsent" ADD CONSTRAINT "PatientConsent_consultationId_patientId_clinicId_fkey" FOREIGN KEY ("consultationId", "patientId", "clinicId") REFERENCES "ClinicalNote" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TreatmentPlan" DROP CONSTRAINT "TreatmentPlan_appointmentId_fkey";

ALTER TABLE "TreatmentPlan" ADD CONSTRAINT "TreatmentPlan_appointmentId_patientId_clinicId_fkey" FOREIGN KEY ("appointmentId", "patientId", "clinicId") REFERENCES "Appointment" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "TreatmentPlan" ADD CONSTRAINT "TreatmentPlan_clinicalNoteId_patientId_clinicId_fkey" FOREIGN KEY ("clinicalNoteId", "patientId", "clinicId") REFERENCES "ClinicalNote" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Prescription" DROP CONSTRAINT "Prescription_clinicalNoteId_clinicId_fkey";

ALTER TABLE "Prescription" ADD CONSTRAINT "Prescription_clinicalNoteId_patientId_clinicId_fkey" FOREIGN KEY ("clinicalNoteId", "patientId", "clinicId") REFERENCES "ClinicalNote" ("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
