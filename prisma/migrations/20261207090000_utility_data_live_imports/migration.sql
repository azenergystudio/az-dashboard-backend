-- =====================================================================
-- Utility data (emission factors, tariffs, bills, calibration,
-- benchmarks), meter hierarchy, parameter source meter, room / tenant
-- areas, and live-data CSV gap-fill imports.
-- Additive only: no existing data is changed.
-- =====================================================================

-- Areas ----------------------------------------------------------------
ALTER TABLE "Building" ADD COLUMN "tenantArea" DOUBLE PRECISION;
ALTER TABLE "Building" ADD COLUMN "landlordArea" DOUBLE PRECISION;
ALTER TABLE "Room" ADD COLUMN "area" DOUBLE PRECISION;

-- Meter hierarchy -------------------------------------------------------
ALTER TABLE "Device" ADD COLUMN "parentDeviceId" TEXT;
CREATE INDEX "Device_parentDeviceId_idx" ON "Device"("parentDeviceId");
ALTER TABLE "Device" ADD CONSTRAINT "Device_parentDeviceId_fkey"
  FOREIGN KEY ("parentDeviceId") REFERENCES "Device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Meter that measures an equipment parameter ---------------------------
ALTER TABLE "AssetParameter" ADD COLUMN "sourceDeviceId" TEXT;
CREATE INDEX "AssetParameter_sourceDeviceId_idx" ON "AssetParameter"("sourceDeviceId");
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_sourceDeviceId_fkey"
  FOREIGN KEY ("sourceDeviceId") REFERENCES "Device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Live rows written by a CSV import (nullable, no rewrite of the table) --
ALTER TABLE "LiveData" ADD COLUMN "importBatchId" TEXT;

-- Emission factors ------------------------------------------------------
CREATE TABLE "EmissionFactor" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "scope" INTEGER,
    "source" TEXT,
    "notes" TEXT,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "EmissionFactor_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "EmissionFactor_organizationId_idx" ON "EmissionFactor"("organizationId");
CREATE INDEX "EmissionFactor_buildingId_kind_idx" ON "EmissionFactor"("buildingId", "kind");
ALTER TABLE "EmissionFactor" ADD CONSTRAINT "EmissionFactor_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Tariffs ---------------------------------------------------------------
CREATE TABLE "UtilityTariff" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "utility" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "rate" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'AED',
    "source" TEXT,
    "notes" TEXT,
    "validFrom" TIMESTAMP(3),
    "validTo" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UtilityTariff_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "UtilityTariff_organizationId_idx" ON "UtilityTariff"("organizationId");
CREATE INDEX "UtilityTariff_buildingId_utility_idx" ON "UtilityTariff"("buildingId", "utility");
ALTER TABLE "UtilityTariff" ADD CONSTRAINT "UtilityTariff_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Bills -----------------------------------------------------------------
CREATE TABLE "UtilityBill" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "utility" TEXT NOT NULL,
    "deviceId" TEXT,
    "accountNumber" TEXT NOT NULL DEFAULT '',
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "consumption" DOUBLE PRECISION,
    "unit" TEXT NOT NULL,
    "cost" DOUBLE PRECISION,
    "currency" TEXT NOT NULL DEFAULT 'AED',
    "status" TEXT NOT NULL DEFAULT 'ACTUAL',
    "remarks" TEXT,
    "source" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "UtilityBill_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "UtilityBill_buildingId_utility_accountNumber_periodStart_key"
  ON "UtilityBill"("buildingId", "utility", "accountNumber", "periodStart");
CREATE INDEX "UtilityBill_organizationId_idx" ON "UtilityBill"("organizationId");
CREATE INDEX "UtilityBill_buildingId_periodStart_idx" ON "UtilityBill"("buildingId", "periodStart");
ALTER TABLE "UtilityBill" ADD CONSTRAINT "UtilityBill_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UtilityBill" ADD CONSTRAINT "UtilityBill_deviceId_fkey"
  FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Calibration -----------------------------------------------------------
CREATE TABLE "CalibrationResult" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "utility" TEXT NOT NULL DEFAULT 'ELECTRICITY',
    "method" TEXT,
    "periodFrom" TIMESTAMP(3),
    "periodTo" TIMESTAMP(3),
    "points" INTEGER,
    "nmbe" DOUBLE PRECISION,
    "cvrmse" DOUBLE PRECISION,
    "nmbeLimit" DOUBLE PRECISION,
    "cvrmseLimit" DOUBLE PRECISION,
    "passed" BOOLEAN,
    "comparedWith" TEXT,
    "notes" TEXT,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CalibrationResult_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "CalibrationResult_organizationId_idx" ON "CalibrationResult"("organizationId");
CREATE INDEX "CalibrationResult_buildingId_idx" ON "CalibrationResult"("buildingId");
ALTER TABLE "CalibrationResult" ADD CONSTRAINT "CalibrationResult_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Benchmarks / targets --------------------------------------------------
CREATE TABLE "Benchmark" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL DEFAULT 'BENCHMARK',
    "metric" TEXT NOT NULL,
    "appliesTo" TEXT NOT NULL DEFAULT 'WHOLE_BUILDING',
    "name" TEXT NOT NULL,
    "category" TEXT,
    "statistic" TEXT,
    "value" DOUBLE PRECISION NOT NULL,
    "unit" TEXT NOT NULL,
    "normalizedValue" DOUBLE PRECISION,
    "source" TEXT,
    "notes" TEXT,
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Benchmark_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "Benchmark_organizationId_idx" ON "Benchmark"("organizationId");
CREATE INDEX "Benchmark_buildingId_metric_idx" ON "Benchmark"("buildingId", "metric");
ALTER TABLE "Benchmark" ADD CONSTRAINT "Benchmark_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Live data CSV imports -------------------------------------------------
CREATE TABLE "LiveImportBatch" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "fileName" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
    "intervalSeconds" INTEGER NOT NULL DEFAULT 3600,
    "receivedRows" INTEGER NOT NULL DEFAULT 0,
    "insertedRows" INTEGER NOT NULL DEFAULT 0,
    "duplicateRows" INTEGER NOT NULL DEFAULT 0,
    "conflictRows" INTEGER NOT NULL DEFAULT 0,
    "replacedRows" INTEGER NOT NULL DEFAULT 0,
    "keptRows" INTEGER NOT NULL DEFAULT 0,
    "rejectedRows" INTEGER NOT NULL DEFAULT 0,
    "fromAt" TIMESTAMP(3),
    "toAt" TIMESTAMP(3),
    "summary" JSONB,
    "createdById" TEXT,
    "createdByName" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "LiveImportBatch_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LiveImportBatch_organizationId_idx" ON "LiveImportBatch"("organizationId");
CREATE INDEX "LiveImportBatch_buildingId_createdAt_idx" ON "LiveImportBatch"("buildingId", "createdAt");
CREATE INDEX "LiveImportBatch_status_idx" ON "LiveImportBatch"("status");
ALTER TABLE "LiveImportBatch" ADD CONSTRAINT "LiveImportBatch_buildingId_fkey"
  FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "LiveImportConflict" (
    "id" BIGSERIAL NOT NULL,
    "batchId" TEXT NOT NULL,
    "entityType" "AssetKind" NOT NULL,
    "entityId" TEXT NOT NULL,
    "parameterId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "csvValue" DOUBLE PRECISION NOT NULL,
    "liveValue" DOUBLE PRECISION,
    "liveCount" INTEGER NOT NULL DEFAULT 0,
    "liveFrom" TIMESTAMP(3),
    "liveTo" TIMESTAMP(3),
    "decision" TEXT,
    "replaced" JSONB,
    "decidedAt" TIMESTAMP(3),
    CONSTRAINT "LiveImportConflict_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "LiveImportConflict_batchId_decision_idx" ON "LiveImportConflict"("batchId", "decision");
CREATE INDEX "LiveImportConflict_batchId_recordedAt_idx" ON "LiveImportConflict"("batchId", "recordedAt");
ALTER TABLE "LiveImportConflict" ADD CONSTRAINT "LiveImportConflict_batchId_fkey"
  FOREIGN KEY ("batchId") REFERENCES "LiveImportBatch"("id") ON DELETE CASCADE ON UPDATE CASCADE;
