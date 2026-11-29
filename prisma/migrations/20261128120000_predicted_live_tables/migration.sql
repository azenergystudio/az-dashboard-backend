-- =====================================================================
-- 1. Predicted and live values get their own tables.
--    TelemetryReading  ->  PredictedData (uploaded model values)
--                       +  LiveData      (BMS gateway / Digital Twin)
--    TelemetryLatest   ->  LatestValue
--    HistoryEntityType ->  AssetKind
--    History models are renamed to Parameter templates in the next migration.
-- =====================================================================

ALTER TYPE "HistoryEntityType" RENAME TO "AssetKind";

CREATE TABLE "PredictedData" (
    "id"          BIGSERIAL        NOT NULL,
    "buildingId"  TEXT             NOT NULL,
    "entityType"  "AssetKind"      NOT NULL,
    "entityId"    TEXT             NOT NULL,
    "deviceId"    TEXT,
    "equipmentId" TEXT,
    "parameterId" TEXT             NOT NULL,
    "recordedAt"  TIMESTAMP(3)     NOT NULL,
    "value"       DOUBLE PRECISION NOT NULL,
    "source"      "DataSource"     NOT NULL DEFAULT 'IMPORT',
    "createdAt"   TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PredictedData_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PredictedData_entityId_parameterId_recordedAt_key" ON "PredictedData"("entityId", "parameterId", "recordedAt");
CREATE INDEX "PredictedData_buildingId_recordedAt_idx" ON "PredictedData"("buildingId", "recordedAt");
CREATE INDEX "PredictedData_entityId_recordedAt_idx" ON "PredictedData"("entityId", "recordedAt");

CREATE TABLE "LiveData" (
    "id"          BIGSERIAL        NOT NULL,
    "buildingId"  TEXT             NOT NULL,
    "entityType"  "AssetKind"      NOT NULL,
    "entityId"    TEXT             NOT NULL,
    "deviceId"    TEXT,
    "equipmentId" TEXT,
    "parameterId" TEXT             NOT NULL,
    "recordedAt"  TIMESTAMP(3)     NOT NULL,
    "value"       DOUBLE PRECISION NOT NULL,
    "quality"     TEXT                      DEFAULT 'GOOD',
    "source"      "DataSource"     NOT NULL DEFAULT 'API',
    "createdAt"   TIMESTAMP(3)     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LiveData_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LiveData_entityId_parameterId_recordedAt_key" ON "LiveData"("entityId", "parameterId", "recordedAt");
CREATE INDEX "LiveData_buildingId_recordedAt_idx" ON "LiveData"("buildingId", "recordedAt");
CREATE INDEX "LiveData_entityId_recordedAt_idx" ON "LiveData"("entityId", "recordedAt");

-- Move existing rows (building resolved through room -> floor).
INSERT INTO "PredictedData" ("buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value", "source", "createdAt")
SELECT f."buildingId", t."entityType", COALESCE(t."deviceId", t."equipmentId"), t."deviceId", t."equipmentId", t."parameterId",
       t."recordedAt", t."value", t."source", t."createdAt"
FROM "TelemetryReading" t
LEFT JOIN "Device" d ON d."id" = t."deviceId"
LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId")
JOIN "Floor" f ON f."id" = r."floorId"
WHERE t."source"::text NOT IN ('DIGITAL_TWIN', 'API')
ORDER BY t."recordedAt"
ON CONFLICT ("entityId", "parameterId", "recordedAt") DO NOTHING;

INSERT INTO "LiveData" ("buildingId", "entityType", "entityId", "deviceId", "equipmentId", "parameterId", "recordedAt", "value", "quality", "source", "createdAt")
SELECT f."buildingId", t."entityType", COALESCE(t."deviceId", t."equipmentId"), t."deviceId", t."equipmentId", t."parameterId",
       t."recordedAt", t."value", t."quality", t."source", t."createdAt"
FROM "TelemetryReading" t
LEFT JOIN "Device" d ON d."id" = t."deviceId"
LEFT JOIN "Equipment" e ON e."id" = t."equipmentId"
JOIN "Room" r ON r."id" = COALESCE(d."roomId", e."roomId")
JOIN "Floor" f ON f."id" = r."floorId"
WHERE t."source"::text IN ('DIGITAL_TWIN', 'API')
ORDER BY t."recordedAt"
ON CONFLICT ("entityId", "parameterId", "recordedAt") DO NOTHING;

ALTER TABLE "PredictedData" ADD CONSTRAINT "PredictedData_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedData" ADD CONSTRAINT "PredictedData_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedData" ADD CONSTRAINT "PredictedData_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedData" ADD CONSTRAINT "PredictedData_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "LiveData" ADD CONSTRAINT "LiveData_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveData" ADD CONSTRAINT "LiveData_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveData" ADD CONSTRAINT "LiveData_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LiveData" ADD CONSTRAINT "LiveData_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

DROP TABLE "TelemetryReading";

-- Latest values: same data, clearer name.
ALTER TABLE "TelemetryLatest" RENAME TO "LatestValue";
ALTER TABLE "LatestValue" RENAME CONSTRAINT "TelemetryLatest_pkey" TO "LatestValue_pkey";
ALTER TABLE "LatestValue" RENAME CONSTRAINT "TelemetryLatest_deviceId_fkey" TO "LatestValue_deviceId_fkey";
ALTER TABLE "LatestValue" RENAME CONSTRAINT "TelemetryLatest_equipmentId_fkey" TO "LatestValue_equipmentId_fkey";
ALTER TABLE "LatestValue" RENAME CONSTRAINT "TelemetryLatest_parameterId_fkey" TO "LatestValue_parameterId_fkey";
ALTER INDEX "TelemetryLatest_entityId_parameterId_kind_key" RENAME TO "LatestValue_entityId_parameterId_kind_key";
ALTER INDEX "TelemetryLatest_buildingId_kind_idx" RENAME TO "LatestValue_buildingId_kind_idx";
ALTER INDEX "TelemetryLatest_buildingId_recordedAt_idx" RENAME TO "LatestValue_buildingId_recordedAt_idx";

-- History models are kept: the next migration renames them to Parameter templates.

-- Predicted uploads of device / equipment values: kind TELEMETRY -> ASSET.
UPDATE "PredictedDataset" SET "kind" = 'ASSET' WHERE "kind" = 'TELEMETRY';

-- =====================================================================
-- 2. Permissions
-- =====================================================================

DELETE FROM "Permission" WHERE "name" LIKE 'history-models.%';
UPDATE "Permission" SET "name" = 'data.read', "description" = 'View live and predicted data' WHERE "name" = 'telemetry.read';

ALTER TYPE "PermissionModule" RENAME TO "PermissionModule_old";
CREATE TYPE "PermissionModule" AS ENUM ('AUTH', 'USERS', 'ORGANIZATIONS', 'BUILDINGS', 'FLOORS', 'ROOMS', 'DEVICE_TYPES', 'DEVICES', 'EQUIPMENT_TYPES', 'EQUIPMENTS', 'PARAMETERS', 'LIGHTING', 'LIGHTING_INSTALLATIONS', 'PERMISSIONS', 'ROLE_PERMISSIONS', 'USER_PERMISSIONS', 'SENSORS', 'DATA', 'IMPORTS', 'REPORTS', 'AI', 'AUDIT', 'SETTINGS');
ALTER TABLE "Permission" ALTER COLUMN "module" TYPE "PermissionModule"
  USING (CASE WHEN "module"::text = 'TELEMETRY' THEN 'DATA' ELSE "module"::text END)::"PermissionModule";
DROP TYPE "PermissionModule_old";

-- Every organization admin and user can read their organization's data.
INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT 'rp_' || md5(r."id" || p."id"), r."id", p."id", NOW()
FROM "Role" r
JOIN "Permission" p ON p."name" IN (
  'buildings.read', 'floors.read', 'rooms.read', 'devices.read', 'device-types.read', 'equipments.read',
  'equipment-types.read', 'sensors.read', 'lighting.read', 'lighting-installations.read', 'parameters.read',
  'data.read', 'reports.read', 'ai.chat')
WHERE r."name" IN ('ORGANIZATION_ADMIN', 'USER')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT 'rp_' || md5(r."id" || p."id"), r."id", p."id", NOW()
FROM "Role" r JOIN "Permission" p ON p."name" = 'users.read'
WHERE r."name" = 'ORGANIZATION_ADMIN'
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- Organization admins: "add / edit users" becomes a per-person permission so a
-- super admin can switch it off. Existing admins keep it (granted to each one).
INSERT INTO "UserPermission" ("id", "userId", "permissionId", "createdAt")
SELECT 'up_' || md5(u."id" || rp."permissionId"), u."id", rp."permissionId", NOW()
FROM "User" u
JOIN "Role" r ON r."id" = u."roleId" AND r."name" = 'ORGANIZATION_ADMIN'
JOIN "RolePermission" rp ON rp."roleId" = r."id"
JOIN "Permission" p ON p."id" = rp."permissionId" AND p."name" NOT LIKE '%.read' AND p."name" <> 'ai.chat'
ON CONFLICT ("userId", "permissionId") DO NOTHING;

DELETE FROM "RolePermission" rp
USING "Role" r, "Permission" p
WHERE rp."roleId" = r."id" AND rp."permissionId" = p."id"
  AND r."name" = 'ORGANIZATION_ADMIN' AND p."name" NOT LIKE '%.read' AND p."name" <> 'ai.chat';

-- Users have read access only: no individual permissions.
DELETE FROM "UserPermission" up
USING "User" u, "Role" r
WHERE up."userId" = u."id" AND u."roleId" = r."id" AND r."name" = 'USER';

-- The User role is read-only: dashboard data only (no management lists).
DELETE FROM "RolePermission" rp
USING "Role" r, "Permission" p
WHERE rp."roleId" = r."id" AND rp."permissionId" = p."id" AND r."name" = 'USER'
  AND ((p."name" NOT LIKE '%.read' AND p."name" <> 'ai.chat')
       OR p."name" IN ('users.read', 'organizations.read', 'permissions.read', 'role-permissions.read', 'user-permissions.read', 'audit.read', 'settings.read'));
