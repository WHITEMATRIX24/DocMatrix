BEGIN;

-- Preserve legacy records: refuse to deploy constraints over inconsistent links.
-- The error lists up to 20 treatment IDs for an authorized, audited correction.
-- Lock parent ownership and treatment writes throughout preflight and constraint creation.
LOCK TABLE "PatientOdontogram", "Appointment", "Invoice", "TreatmentPlan", "OdontogramTreatment" IN SHARE ROW EXCLUSIVE MODE;
DO $$
DECLARE invalid_ids TEXT;
BEGIN
  SELECT string_agg(id, ', ') INTO invalid_ids FROM (
    SELECT t.id FROM "OdontogramTreatment" t
    WHERE NOT EXISTS (SELECT 1 FROM "PatientOdontogram" o WHERE o.id=t."odontogramId" AND o."patientId"=t."patientId" AND o."clinicId"=t."clinicId")
      OR (t."appointmentId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Appointment" a WHERE a.id=t."appointmentId" AND a."patientId"=t."patientId" AND a."clinicId"=t."clinicId"))
      OR (t."invoiceId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "Invoice" i WHERE i.id=t."invoiceId" AND i."patientId"=t."patientId" AND i."clinicId"=t."clinicId"))
      OR (t."treatmentPlanId" IS NOT NULL AND NOT EXISTS (SELECT 1 FROM "TreatmentPlan" p WHERE p.id=t."treatmentPlanId" AND p."patientId"=t."patientId" AND p."clinicId"=t."clinicId"))
    ORDER BY t.id LIMIT 20
  ) invalid;
  IF invalid_ids IS NOT NULL THEN
    RAISE EXCEPTION 'Odontogram reference migration blocked. Invalid treatment IDs: %. Correct links through an authorized audited process before retrying; no records were changed.', invalid_ids;
  END IF;
END $$;

CREATE UNIQUE INDEX "PatientOdontogram_id_patientId_clinicId_key" ON "PatientOdontogram"("id", "patientId", "clinicId");
CREATE UNIQUE INDEX "Invoice_id_patientId_clinicId_key" ON "Invoice"("id", "patientId", "clinicId");
CREATE UNIQUE INDEX "TreatmentPlan_id_patientId_clinicId_key" ON "TreatmentPlan"("id", "patientId", "clinicId");

ALTER TABLE "OdontogramTreatment" DROP CONSTRAINT "OdontogramTreatment_odontogramId_fkey";
ALTER TABLE "OdontogramTreatment" ADD CONSTRAINT "OdontogramTreatment_odontogramId_patientId_clinicId_fkey" FOREIGN KEY ("odontogramId", "patientId", "clinicId") REFERENCES "PatientOdontogram"("id", "patientId", "clinicId") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OdontogramTreatment" ADD CONSTRAINT "OdontogramTreatment_appointmentId_patientId_clinicId_fkey" FOREIGN KEY ("appointmentId", "patientId", "clinicId") REFERENCES "Appointment"("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OdontogramTreatment" ADD CONSTRAINT "OdontogramTreatment_invoiceId_patientId_clinicId_fkey" FOREIGN KEY ("invoiceId", "patientId", "clinicId") REFERENCES "Invoice"("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OdontogramTreatment" ADD CONSTRAINT "OdontogramTreatment_treatmentPlanId_patientId_clinicId_fkey" FOREIGN KEY ("treatmentPlanId", "patientId", "clinicId") REFERENCES "TreatmentPlan"("id", "patientId", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

COMMIT;
