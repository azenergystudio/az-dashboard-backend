-- Copy platform super admins into dedicated client databases (default on)
ALTER TABLE "Organization" ADD COLUMN "copySuperAdmins" BOOLEAN NOT NULL DEFAULT true;

-- Live and predicted readings may share entity/parameter/timestamp: add source to the key
DROP INDEX IF EXISTS "TelemetryReading_entityType_deviceId_equipmentId_parameterI_key";
CREATE UNIQUE INDEX "TelemetryReading_entityType_deviceId_equipmentId_parameterI_key" ON "TelemetryReading"("entityType", "deviceId", "equipmentId", "parameterId", "recordedAt", "source");

-- Predicted data upload history
CREATE TABLE "PredictedDataset" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "scenarioType" TEXT,
    "mode" TEXT NOT NULL,
    "fileName" TEXT,
    "sheetName" TEXT,
    "columnCount" INTEGER NOT NULL DEFAULT 0,
    "timestampCount" INTEGER NOT NULL DEFAULT 0,
    "valueCount" INTEGER NOT NULL DEFAULT 0,
    "deletedCount" INTEGER NOT NULL DEFAULT 0,
    "fromAt" TIMESTAMP(3),
    "toAt" TIMESTAMP(3),
    "summary" JSONB,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PredictedDataset_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PredictedDataset_organizationId_idx" ON "PredictedDataset"("organizationId");
CREATE INDEX "PredictedDataset_buildingId_kind_idx" ON "PredictedDataset"("buildingId", "kind");

ALTER TABLE "PredictedDataset" ADD CONSTRAINT "PredictedDataset_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
