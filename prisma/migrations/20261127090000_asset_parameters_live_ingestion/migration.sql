-- Live data ingestion, device/equipment parameters, latest values.

-- 1. TelemetryReading.seqNo: application counter (INT) -> database sequence (BIGINT).
ALTER TABLE "TelemetryReading" ALTER COLUMN "seqNo" SET DATA TYPE BIGINT;
CREATE SEQUENCE IF NOT EXISTS "TelemetryReading_seqNo_seq" AS BIGINT;
ALTER TABLE "TelemetryReading" ALTER COLUMN "seqNo" SET DEFAULT nextval('"TelemetryReading_seqNo_seq"');
ALTER SEQUENCE "TelemetryReading_seqNo_seq" OWNED BY "TelemetryReading"."seqNo";
SELECT setval('"TelemetryReading_seqNo_seq"', COALESCE((SELECT MAX("seqNo") FROM "TelemetryReading"), 0) + 1, false);

CREATE INDEX IF NOT EXISTS "TelemetryReading_deviceId_recordedAt_idx" ON "TelemetryReading"("deviceId", "recordedAt");
CREATE INDEX IF NOT EXISTS "TelemetryReading_equipmentId_recordedAt_idx" ON "TelemetryReading"("equipmentId", "recordedAt");

-- 2. AssetParameter
CREATE TABLE "AssetParameter" (
    "id" TEXT NOT NULL,
    "seqNo" SERIAL NOT NULL,
    "entityType" "HistoryEntityType" NOT NULL,
    "deviceId" TEXT,
    "equipmentId" TEXT,
    "parameterId" TEXT NOT NULL,
    "endUseId" TEXT,
    "isEnergyMeter" BOOLEAN NOT NULL DEFAULT false,
    "pointName" TEXT,
    "displayOrder" INTEGER,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "AssetParameter_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "AssetParameter_seqNo_key" ON "AssetParameter"("seqNo");
CREATE UNIQUE INDEX "AssetParameter_deviceId_parameterId_key" ON "AssetParameter"("deviceId", "parameterId");
CREATE UNIQUE INDEX "AssetParameter_equipmentId_parameterId_key" ON "AssetParameter"("equipmentId", "parameterId");
CREATE INDEX "AssetParameter_parameterId_idx" ON "AssetParameter"("parameterId");
CREATE INDEX "AssetParameter_endUseId_idx" ON "AssetParameter"("endUseId");
CREATE INDEX "AssetParameter_pointName_idx" ON "AssetParameter"("pointName");
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_endUseId_fkey" FOREIGN KEY ("endUseId") REFERENCES "EnergyEndUse"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- 3. TelemetryLatest
CREATE TABLE "TelemetryLatest" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "entityType" "HistoryEntityType" NOT NULL,
    "entityId" TEXT NOT NULL,
    "deviceId" TEXT,
    "equipmentId" TEXT,
    "parameterId" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "quality" TEXT,
    "source" "DataSource" NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "TelemetryLatest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "TelemetryLatest_entityId_parameterId_kind_key" ON "TelemetryLatest"("entityId", "parameterId", "kind");
CREATE INDEX "TelemetryLatest_buildingId_kind_idx" ON "TelemetryLatest"("buildingId", "kind");
CREATE INDEX "TelemetryLatest_buildingId_recordedAt_idx" ON "TelemetryLatest"("buildingId", "recordedAt");
ALTER TABLE "TelemetryLatest" ADD CONSTRAINT "TelemetryLatest_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelemetryLatest" ADD CONSTRAINT "TelemetryLatest_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "TelemetryLatest" ADD CONSTRAINT "TelemetryLatest_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 4. IngestionKey
CREATE TABLE "IngestionKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "buildingId" TEXT,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastUsedAt" TIMESTAMP(3),
    "lastIp" TEXT,
    "totalReadings" BIGINT NOT NULL DEFAULT 0,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    CONSTRAINT "IngestionKey_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "IngestionKey_keyHash_key" ON "IngestionKey"("keyHash");
CREATE INDEX "IngestionKey_organizationId_idx" ON "IngestionKey"("organizationId");
ALTER TABLE "IngestionKey" ADD CONSTRAINT "IngestionKey_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "IngestionKey" ADD CONSTRAINT "IngestionKey_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- 5. Back-fill: every (item, parameter) pair that already has readings becomes a mapped parameter.
INSERT INTO "AssetParameter" ("id", "entityType", "deviceId", "equipmentId", "parameterId", "isEnergyMeter", "updatedAt")
SELECT 'ap_' || md5(COALESCE(t."deviceId", '') || COALESCE(t."equipmentId", '') || t."parameterId"),
       t."entityType", t."deviceId", t."equipmentId", t."parameterId",
       (p."unit" ILIKE 'kw' AND p."name" ~* '(electric|power)'),
       CURRENT_TIMESTAMP
FROM (SELECT DISTINCT "entityType", "deviceId", "equipmentId", "parameterId" FROM "TelemetryReading") t
JOIN "Parameter" p ON p."id" = t."parameterId"
ON CONFLICT DO NOTHING;

-- 6. Back-fill latest values (newest reading per item + parameter + kind).
INSERT INTO "TelemetryLatest" ("id", "buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "kind", "value", "quality", "source", "recordedAt", "updatedAt")
SELECT 'tl_' || md5(x."entityId" || x."parameterId" || x."kind"), x."buildingId", x."entityType", x."entityId", x."deviceId", x."equipmentId",
       x."parameterId", x."kind", x."value", x."quality", x."source", x."recordedAt", CURRENT_TIMESTAMP
FROM (
  SELECT DISTINCT ON (COALESCE(t."deviceId", t."equipmentId"), t."parameterId", CASE WHEN t."source" IN ('DIGITAL_TWIN', 'API') THEN 'LIVE' ELSE 'PREDICTED' END)
         COALESCE(t."deviceId", t."equipmentId") AS "entityId",
         CASE WHEN t."source" IN ('DIGITAL_TWIN', 'API') THEN 'LIVE' ELSE 'PREDICTED' END AS "kind",
         f."buildingId", t."entityType", t."deviceId", t."equipmentId", t."parameterId", t."value", t."quality", t."source", t."recordedAt"
  FROM "TelemetryReading" t
  LEFT JOIN "Device" d ON d."id" = t."deviceId"
  LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
  JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId")
  JOIN "Floor" f ON f."id" = r."floorId"
  ORDER BY COALESCE(t."deviceId", t."equipmentId"), t."parameterId",
           CASE WHEN t."source" IN ('DIGITAL_TWIN', 'API') THEN 'LIVE' ELSE 'PREDICTED' END, t."recordedAt" DESC
) x
ON CONFLICT DO NOTHING;
