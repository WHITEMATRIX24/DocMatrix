ALTER TABLE "Patient" ALTER COLUMN "dateOfBirth" DROP NOT NULL, ADD COLUMN "age" INTEGER;
ALTER TABLE "Patient" ADD CONSTRAINT "Patient_age_check" CHECK ("age" IS NULL OR ("age" >= 0 AND "age" <= 130));
