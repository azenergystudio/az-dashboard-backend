-- HVAC equipment and Other equipment (plug loads, appliances …) share one table.
ALTER TABLE "Equipment" ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'HVAC';
CREATE INDEX IF NOT EXISTS "Equipment_category_idx" ON "Equipment"("category");

-- Any two assets of a building can be attached to each other (sensor ↔ device,
-- lighting ↔ sensor …). Equipment ↔ device keeps its own table (EquipmentDevice).
CREATE TABLE IF NOT EXISTS "AssetAttachment" (
  "id" TEXT NOT NULL,
  "buildingId" TEXT NOT NULL,
  "aKind" TEXT NOT NULL,
  "aId" TEXT NOT NULL,
  "bKind" TEXT NOT NULL,
  "bId" TEXT NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "AssetAttachment_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "AssetAttachment_aKind_aId_bKind_bId_key" ON "AssetAttachment"("aKind", "aId", "bKind", "bId");
CREATE INDEX IF NOT EXISTS "AssetAttachment_aKind_aId_idx" ON "AssetAttachment"("aKind", "aId");
CREATE INDEX IF NOT EXISTS "AssetAttachment_bKind_bId_idx" ON "AssetAttachment"("bKind", "bId");
CREATE INDEX IF NOT EXISTS "AssetAttachment_buildingId_idx" ON "AssetAttachment"("buildingId");
