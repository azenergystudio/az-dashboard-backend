-- Sensors and lighting carry their own data (predicted / live), room mappings,
-- lighting installations get their own tag, and schematics.
ALTER TYPE "AssetKind" ADD VALUE IF NOT EXISTS 'SENSOR';
ALTER TYPE "AssetKind" ADD VALUE IF NOT EXISTS 'LIGHTING';

-- Lighting installation: own tag + name; several installations of a type per room allowed.
ALTER TABLE "LightingInstallation" ADD COLUMN IF NOT EXISTS "tag" TEXT;
ALTER TABLE "LightingInstallation" ADD COLUMN IF NOT EXISTS "name" TEXT;
UPDATE "LightingInstallation" li
   SET "tag" = l."tag" || '-' || r."roomNumber"
  FROM "Lighting" l, "Room" r
 WHERE l."id" = li."lightingId" AND r."id" = li."roomId" AND li."tag" IS NULL;
DROP INDEX IF EXISTS "LightingInstallation_lightingId_roomId_key";
CREATE INDEX IF NOT EXISTS "LightingInstallation_roomId_tag_idx" ON "LightingInstallation"("roomId", "tag");

-- Parameters measured by a sensor / lighting installation.
ALTER TABLE "AssetParameter" ADD COLUMN IF NOT EXISTS "sensorId" TEXT;
ALTER TABLE "AssetParameter" ADD COLUMN IF NOT EXISTS "lightingInstallationId" TEXT;
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_sensorId_fkey"
  FOREIGN KEY ("sensorId") REFERENCES "Sensor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AssetParameter" ADD CONSTRAINT "AssetParameter_lightingInstallationId_fkey"
  FOREIGN KEY ("lightingInstallationId") REFERENCES "LightingInstallation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS "AssetParameter_sensorId_parameterId_key" ON "AssetParameter"("sensorId", "parameterId");
CREATE UNIQUE INDEX IF NOT EXISTS "AssetParameter_lightingInstallationId_parameterId_key" ON "AssetParameter"("lightingInstallationId", "parameterId");

-- Rooms a sensor / lighting installation also serves.
CREATE TABLE IF NOT EXISTS "SensorRoomMapping" (
  "id" TEXT NOT NULL,
  "sensorId" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SensorRoomMapping_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SensorRoomMapping_sensorId_roomId_key" ON "SensorRoomMapping"("sensorId", "roomId");
ALTER TABLE "SensorRoomMapping" ADD CONSTRAINT "SensorRoomMapping_sensorId_fkey"
  FOREIGN KEY ("sensorId") REFERENCES "Sensor"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "SensorRoomMapping" ADD CONSTRAINT "SensorRoomMapping_roomId_fkey"
  FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE IF NOT EXISTS "LightingRoomMapping" (
  "id" TEXT NOT NULL,
  "lightingInstallationId" TEXT NOT NULL,
  "roomId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LightingRoomMapping_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "LightingRoomMapping_lightingInstallationId_roomId_key" ON "LightingRoomMapping"("lightingInstallationId", "roomId");
ALTER TABLE "LightingRoomMapping" ADD CONSTRAINT "LightingRoomMapping_lightingInstallationId_fkey"
  FOREIGN KEY ("lightingInstallationId") REFERENCES "LightingInstallation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "LightingRoomMapping" ADD CONSTRAINT "LightingRoomMapping_roomId_fkey"
  FOREIGN KEY ("roomId") REFERENCES "Room"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Schematics.
CREATE TABLE IF NOT EXISTS "Schematic" (
  "id" TEXT NOT NULL,
  "buildingId" TEXT NOT NULL,
  "floorId" TEXT,
  "name" TEXT NOT NULL,
  "image" TEXT,
  "width" INTEGER,
  "height" INTEGER,
  "shapes" JSONB NOT NULL DEFAULT '[]',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "Schematic_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "Schematic_buildingId_idx" ON "Schematic"("buildingId");
