-- AlterTable
ALTER TABLE "User" ADD COLUMN     "hprId" TEXT;

-- CreateTable
CREATE TABLE "PatientAbhaLink" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "abhaNumber" TEXT NOT NULL,
    "abhaAddress" TEXT NOT NULL,
    "kycVerified" BOOLEAN NOT NULL DEFAULT false,
    "verifiedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "PatientAbhaLink_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmFacility" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "hfrFacilityId" TEXT NOT NULL,
    "hipId" TEXT NOT NULL,
    "bridgeId" TEXT,
    "registeredAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "AbdmFacility_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmCareContext" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "patientId" TEXT NOT NULL,
    "abhaLinkId" TEXT NOT NULL,
    "referenceNumber" TEXT NOT NULL,
    "display" TEXT NOT NULL,
    "hiType" TEXT NOT NULL,
    "sourceType" TEXT NOT NULL,
    "sourceId" TEXT NOT NULL,
    "linkedAt" TIMESTAMPTZ(6),
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "AbdmCareContext_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmConsentArtefact" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT NOT NULL,
    "consentId" TEXT NOT NULL,
    "consentDetail" JSONB NOT NULL,
    "hiTypes" TEXT[],
    "dateRangeFrom" TIMESTAMPTZ(6) NOT NULL,
    "dateRangeTo" TIMESTAMPTZ(6) NOT NULL,
    "expiry" TIMESTAMPTZ(6) NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'GRANTED',
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "AbdmConsentArtefact_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AbdmGatewayRequest" (
    "id" TEXT NOT NULL,
    "clinicId" TEXT,
    "requestId" TEXT NOT NULL,
    "operation" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "payload" JSONB,
    "response" JSONB,
    "createdAt" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "AbdmGatewayRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PatientAbhaLink_clinicId_abhaAddress_idx" ON "PatientAbhaLink"("clinicId", "abhaAddress");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAbhaLink_id_clinicId_key" ON "PatientAbhaLink"("id", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAbhaLink_patientId_clinicId_key" ON "PatientAbhaLink"("patientId", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "PatientAbhaLink_clinicId_abhaNumber_key" ON "PatientAbhaLink"("clinicId", "abhaNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmFacility_clinicId_key" ON "AbdmFacility"("clinicId");

-- CreateIndex
CREATE INDEX "AbdmCareContext_clinicId_patientId_idx" ON "AbdmCareContext"("clinicId", "patientId");

-- CreateIndex
CREATE INDEX "AbdmCareContext_abhaLinkId_clinicId_idx" ON "AbdmCareContext"("abhaLinkId", "clinicId");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmCareContext_clinicId_patientId_referenceNumber_key" ON "AbdmCareContext"("clinicId", "patientId", "referenceNumber");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmCareContext_clinicId_sourceType_sourceId_key" ON "AbdmCareContext"("clinicId", "sourceType", "sourceId");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmConsentArtefact_consentId_key" ON "AbdmConsentArtefact"("consentId");

-- CreateIndex
CREATE INDEX "AbdmConsentArtefact_clinicId_status_expiry_idx" ON "AbdmConsentArtefact"("clinicId", "status", "expiry");

-- CreateIndex
CREATE UNIQUE INDEX "AbdmGatewayRequest_requestId_key" ON "AbdmGatewayRequest"("requestId");

-- CreateIndex
CREATE INDEX "AbdmGatewayRequest_clinicId_createdAt_idx" ON "AbdmGatewayRequest"("clinicId", "createdAt");

-- CreateIndex
CREATE INDEX "AbdmGatewayRequest_operation_status_idx" ON "AbdmGatewayRequest"("operation", "status");

-- AddForeignKey
ALTER TABLE "PatientAbhaLink" ADD CONSTRAINT "PatientAbhaLink_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PatientAbhaLink" ADD CONSTRAINT "PatientAbhaLink_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmFacility" ADD CONSTRAINT "AbdmFacility_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmCareContext" ADD CONSTRAINT "AbdmCareContext_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmCareContext" ADD CONSTRAINT "AbdmCareContext_patientId_clinicId_fkey" FOREIGN KEY ("patientId", "clinicId") REFERENCES "Patient"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmCareContext" ADD CONSTRAINT "AbdmCareContext_abhaLinkId_clinicId_fkey" FOREIGN KEY ("abhaLinkId", "clinicId") REFERENCES "PatientAbhaLink"("id", "clinicId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmConsentArtefact" ADD CONSTRAINT "AbdmConsentArtefact_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AbdmGatewayRequest" ADD CONSTRAINT "AbdmGatewayRequest_clinicId_fkey" FOREIGN KEY ("clinicId") REFERENCES "Clinic"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

