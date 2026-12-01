-- CreateTable
CREATE TABLE "PatientOdontogram" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "dentitionType" TEXT NOT NULL DEFAULT 'PERMANENT',
    "lastExaminedAt" TIMESTAMP(3),
    "treatingDoctorId" TEXT,
    "treatingDoctorName" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PatientOdontogram_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OdontogramCondition" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "odontogramId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "toothNumber" INTEGER NOT NULL,
    "toothType" TEXT NOT NULL,
    "conditionCode" TEXT NOT NULL,
    "conditionName" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'Pathology',
    "surfaces" TEXT[],
    "clinicalState" TEXT NOT NULL DEFAULT 'EXISTING',
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "severity" TEXT,
    "colorHex" TEXT,
    "notes" TEXT,
    "appointmentId" TEXT,
    "diagnosedById" TEXT,
    "diagnosedByName" TEXT,
    "diagnosedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OdontogramCondition_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OdontogramTreatment" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "odontogramId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "toothNumber" INTEGER NOT NULL,
    "surfaces" TEXT[],
    "treatmentPlanId" TEXT,
    "appointmentId" TEXT,
    "invoiceId" TEXT,
    "procedureCode" TEXT,
    "procedureName" TEXT NOT NULL,
    "category" TEXT,
    "priority" TEXT NOT NULL DEFAULT 'MEDIUM',
    "estimatedCost" DECIMAL(10,2) NOT NULL DEFAULT 0.00,
    "treatmentStatus" TEXT NOT NULL DEFAULT 'PLANNED',
    "plannedDate" TIMESTAMP(3),
    "completedDate" TIMESTAMP(3),
    "performedById" TEXT,
    "performedByName" TEXT,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OdontogramTreatment_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OdontogramHistory" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "odontogramId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "toothNumber" INTEGER,
    "surfaces" TEXT[],
    "action" TEXT NOT NULL,
    "previousValue" JSONB,
    "newValue" JSONB,
    "appointmentId" TEXT,
    "treatmentId" TEXT,
    "changedById" TEXT,
    "changedByName" TEXT,
    "notes" TEXT,
    "changedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "OdontogramHistory_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "PeriodontalEntry" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "odontogramId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "toothNumber" INTEGER NOT NULL,
    "pocketDepths" JSONB,
    "gingivalMargins" JSONB,
    "cal" JSONB,
    "bleedingOnProbing" BOOLEAN NOT NULL DEFAULT false,
    "recession" INTEGER,
    "mobility" INTEGER,
    "furcation" INTEGER,
    "plaque" BOOLEAN NOT NULL DEFAULT false,
    "calculus" BOOLEAN NOT NULL DEFAULT false,
    "notes" TEXT,
    "recordedById" TEXT,
    "recordedByName" TEXT,
    "recordedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PeriodontalEntry_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PatientOdontogram_clinicId_patientId_key" ON "PatientOdontogram"("clinicId", "patientId");
CREATE UNIQUE INDEX "PatientOdontogram_id_clinicId_key" ON "PatientOdontogram"("id", "clinicId");
CREATE INDEX "PatientOdontogram_clinicId_updatedAt_idx" ON "PatientOdontogram"("clinicId", "updatedAt");

CREATE UNIQUE INDEX "OdontogramCondition_id_clinicId_key" ON "OdontogramCondition"("id", "clinicId");
CREATE INDEX "OdontogramCondition_clinicId_odontogramId_toothNumber_idx" ON "OdontogramCondition"("clinicId", "odontogramId", "toothNumber");
CREATE INDEX "OdontogramCondition_clinicId_patientId_status_idx" ON "OdontogramCondition"("clinicId", "patientId", "status");

CREATE UNIQUE INDEX "OdontogramTreatment_id_clinicId_key" ON "OdontogramTreatment"("id", "clinicId");
CREATE INDEX "OdontogramTreatment_clinicId_odontogramId_toothNumber_idx" ON "OdontogramTreatment"("clinicId", "odontogramId", "toothNumber");
CREATE INDEX "OdontogramTreatment_clinicId_patientId_treatmentStatus_idx" ON "OdontogramTreatment"("clinicId", "patientId", "treatmentStatus");
CREATE INDEX "OdontogramTreatment_clinicId_invoiceId_idx" ON "OdontogramTreatment"("clinicId", "invoiceId");

CREATE INDEX "OdontogramHistory_clinicId_odontogramId_changedAt_idx" ON "OdontogramHistory"("clinicId", "odontogramId", "changedAt");
CREATE INDEX "OdontogramHistory_clinicId_patientId_toothNumber_idx" ON "OdontogramHistory"("clinicId", "patientId", "toothNumber");

CREATE INDEX "PeriodontalEntry_clinicId_odontogramId_toothNumber_idx" ON "PeriodontalEntry"("clinicId", "odontogramId", "toothNumber");
CREATE INDEX "PeriodontalEntry_clinicId_patientId_recordedAt_idx" ON "PeriodontalEntry"("clinicId", "patientId", "recordedAt");

-- AddForeignKey
ALTER TABLE "PatientOdontogram" ADD CONSTRAINT "PatientOdontogram_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "PatientOdontogram" ADD CONSTRAINT "PatientOdontogram_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "OdontogramCondition" ADD CONSTRAINT "OdontogramCondition_odontogramId_fkey" FOREIGN KEY ("odontogramId") REFERENCES "PatientOdontogram"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OdontogramTreatment" ADD CONSTRAINT "OdontogramTreatment_odontogramId_fkey" FOREIGN KEY ("odontogramId") REFERENCES "PatientOdontogram"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "OdontogramHistory" ADD CONSTRAINT "OdontogramHistory_odontogramId_fkey" FOREIGN KEY ("odontogramId") REFERENCES "PatientOdontogram"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PeriodontalEntry" ADD CONSTRAINT "PeriodontalEntry_odontogramId_fkey" FOREIGN KEY ("odontogramId") REFERENCES "PatientOdontogram"("id") ON DELETE CASCADE ON UPDATE CASCADE;
