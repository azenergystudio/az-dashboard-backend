-- =====================================================================
-- 1. History models -> Parameter templates
--    A template is a named list of parameters for a kind of device /
--    equipment (e.g. "FCU parameters"). It holds no readings.
--    If the previous migration already dropped the tables (first version),
--    they are recreated and the sample templates are restored.
-- =====================================================================
DO $$
BEGIN
  IF to_regclass('"HistoryModel"') IS NOT NULL THEN
    ALTER TABLE "HistoryModel" RENAME TO "ParameterTemplate";
    ALTER TABLE "ParameterTemplate" RENAME CONSTRAINT "HistoryModel_pkey" TO "ParameterTemplate_pkey";
    ALTER INDEX "HistoryModel_seqNo_key" RENAME TO "ParameterTemplate_seqNo_key";
    ALTER INDEX "HistoryModel_name_key" RENAME TO "ParameterTemplate_name_key";
    ALTER INDEX "HistoryModel_entityType_idx" RENAME TO "ParameterTemplate_entityType_idx";
    ALTER INDEX "HistoryModel_isActive_idx" RENAME TO "ParameterTemplate_isActive_idx";

    ALTER TABLE "HistoryModelParameter" RENAME TO "ParameterTemplateItem";
    ALTER TABLE "ParameterTemplateItem" RENAME COLUMN "historyModelId" TO "templateId";
    ALTER TABLE "ParameterTemplateItem" RENAME CONSTRAINT "HistoryModelParameter_pkey" TO "ParameterTemplateItem_pkey";
    ALTER TABLE "ParameterTemplateItem" RENAME CONSTRAINT "HistoryModelParameter_historyModelId_fkey" TO "ParameterTemplateItem_templateId_fkey";
    ALTER TABLE "ParameterTemplateItem" RENAME CONSTRAINT "HistoryModelParameter_parameterId_fkey" TO "ParameterTemplateItem_parameterId_fkey";
    ALTER INDEX "HistoryModelParameter_historyModelId_idx" RENAME TO "ParameterTemplateItem_templateId_idx";
    ALTER INDEX "HistoryModelParameter_parameterId_idx" RENAME TO "ParameterTemplateItem_parameterId_idx";
    ALTER INDEX "HistoryModelParameter_historyModelId_parameterId_key" RENAME TO "ParameterTemplateItem_templateId_parameterId_key";
  ELSE
    CREATE TABLE "ParameterTemplate" (
      "id" TEXT NOT NULL,
      "seqNo" INTEGER NOT NULL,
      "name" TEXT NOT NULL,
      "description" TEXT,
      "entityType" "AssetKind" NOT NULL,
      "isActive" BOOLEAN NOT NULL DEFAULT true,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "ParameterTemplate_pkey" PRIMARY KEY ("id")
    );
    CREATE UNIQUE INDEX "ParameterTemplate_seqNo_key" ON "ParameterTemplate"("seqNo");
    CREATE UNIQUE INDEX "ParameterTemplate_name_key" ON "ParameterTemplate"("name");
    CREATE INDEX "ParameterTemplate_entityType_idx" ON "ParameterTemplate"("entityType");
    CREATE INDEX "ParameterTemplate_isActive_idx" ON "ParameterTemplate"("isActive");

    CREATE TABLE "ParameterTemplateItem" (
      "id" TEXT NOT NULL,
      "templateId" TEXT NOT NULL,
      "parameterId" TEXT NOT NULL,
      "displayOrder" INTEGER,
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CONSTRAINT "ParameterTemplateItem_pkey" PRIMARY KEY ("id")
    );
    CREATE INDEX "ParameterTemplateItem_templateId_idx" ON "ParameterTemplateItem"("templateId");
    CREATE INDEX "ParameterTemplateItem_parameterId_idx" ON "ParameterTemplateItem"("parameterId");
    CREATE UNIQUE INDEX "ParameterTemplateItem_templateId_parameterId_key" ON "ParameterTemplateItem"("templateId", "parameterId");
    ALTER TABLE "ParameterTemplateItem" ADD CONSTRAINT "ParameterTemplateItem_templateId_fkey" FOREIGN KEY ("templateId") REFERENCES "ParameterTemplate"("id") ON DELETE CASCADE ON UPDATE CASCADE;
    ALTER TABLE "ParameterTemplateItem" ADD CONSTRAINT "ParameterTemplateItem_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

    -- Restore the sample templates (only their parameters that exist in this database).
    INSERT INTO "ParameterTemplate" ("id", "seqNo", "name", "description", "entityType", "isActive", "updatedAt") VALUES ('hm_fcu', 990001, 'FCU parameters', 'FCU operating values from workbook', 'EQUIPMENT', true, NOW()) ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplate" ("id", "seqNo", "name", "description", "entityType", "isActive", "updatedAt") VALUES ('hm_vrf', 990002, 'VRF outdoor unit parameters', 'VRF cooling and compressor values', 'EQUIPMENT', true, NOW()) ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplate" ("id", "seqNo", "name", "description", "entityType", "isActive", "updatedAt") VALUES ('hm_room_meter', 990003, 'Room energy meter parameters', 'Room lighting and equipment power', 'DEVICE', true, NOW()) ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_fcu_1', 'hm_fcu', p."id", 1 FROM "Parameter" p WHERE p."name" = 'Supply Fan Power' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_fcu') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_fcu_2', 'hm_fcu', p."id", 2 FROM "Parameter" p WHERE p."name" = 'Supply Air flow' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_fcu') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_fcu_3', 'hm_fcu', p."id", 3 FROM "Parameter" p WHERE p."name" = 'Cooling Load' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_fcu') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_vrf_1', 'hm_vrf', p."id", 1 FROM "Parameter" p WHERE p."name" = 'Operating cooling load' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_vrf') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_vrf_2', 'hm_vrf', p."id", 2 FROM "Parameter" p WHERE p."name" = 'Cooling compressor power' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_vrf') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_vrf_3', 'hm_vrf', p."id", 3 FROM "Parameter" p WHERE p."name" = 'Cooling COP' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_vrf') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_meter_1', 'hm_room_meter', p."id", 1 FROM "Parameter" p WHERE p."name" = 'Lights Electricity' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_room_meter') ON CONFLICT DO NOTHING;
    INSERT INTO "ParameterTemplateItem" ("id", "templateId", "parameterId", "displayOrder") SELECT 'hmp_meter_2', 'hm_room_meter', p."id", 2 FROM "Parameter" p WHERE p."name" = 'Equipment Electricity' AND EXISTS (SELECT 1 FROM "ParameterTemplate" t WHERE t."id" = 'hm_room_meter') ON CONFLICT DO NOTHING;
  END IF;
END $$;

-- Clearer names for the sample templates.
UPDATE "ParameterTemplate" SET "name" = 'FCU parameters' WHERE "name" = 'FCU Telemetry';
UPDATE "ParameterTemplate" SET "name" = 'VRF outdoor unit parameters' WHERE "name" = 'VRF Outdoor Unit Telemetry';
UPDATE "ParameterTemplate" SET "name" = 'Room energy meter parameters' WHERE "name" = 'Room Energy Telemetry';

-- Permissions for the Parameter templates page (module PARAMETERS).
INSERT INTO "Permission" ("id", "seqNo", "module", "name", "description", "isActive", "createdAt", "updatedAt")
SELECT 'perm_' || md5(x.name), (SELECT COALESCE(MAX("seqNo"), 0) FROM "Permission") + x.n, 'PARAMETERS', x.name, x.description, true, NOW(), NOW()
FROM (VALUES (1, 'parameter-templates.read', 'View parameter templates'),
             (2, 'parameter-templates.create', 'Create parameter templates'),
             (3, 'parameter-templates.update', 'Edit parameter templates'),
             (4, 'parameter-templates.delete', 'Delete parameter templates')) AS x(n, name, description)
WHERE NOT EXISTS (SELECT 1 FROM "Permission" p WHERE p."name" = x.name);

INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT 'rp_' || md5(r."id" || p."id"), r."id", p."id", NOW()
FROM "Role" r JOIN "Permission" p ON p."name" LIKE 'parameter-templates.%'
WHERE r."name" = 'SUPER_ADMIN' OR (r."name" IN ('ORGANIZATION_ADMIN', 'USER') AND p."name" = 'parameter-templates.read')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;

-- =====================================================================
-- 2. Activity log: numbered automatically, plus who / what snapshots.
-- =====================================================================
CREATE SEQUENCE IF NOT EXISTS "AuditLog_seqNo_seq" OWNED BY "AuditLog"."seqNo";
SELECT setval('"AuditLog_seqNo_seq"', COALESCE((SELECT MAX("seqNo") FROM "AuditLog"), 0) + 1, false);
ALTER TABLE "AuditLog" ALTER COLUMN "seqNo" SET DEFAULT nextval('"AuditLog_seqNo_seq"');

ALTER TABLE "AuditLog" ADD COLUMN "actorEmail" TEXT,
                       ADD COLUMN "actorName" TEXT,
                       ADD COLUMN "actorRole" TEXT,
                       ADD COLUMN "resource" TEXT,
                       ADD COLUMN "targetId" TEXT;
CREATE INDEX "AuditLog_resource_createdAt_idx" ON "AuditLog"("resource", "createdAt");
CREATE INDEX "AuditLog_success_createdAt_idx" ON "AuditLog"("success", "createdAt");

-- =====================================================================
-- 3. Support access (organization admins decide when super admins may enter)
-- =====================================================================
ALTER TABLE "User" ADD COLUMN "supportControl" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "supportAccessEnabled" BOOLEAN NOT NULL DEFAULT false,
                           ADD COLUMN "supportAccessUntil" TIMESTAMP(3),
                           ADD COLUMN "supportAccessChangedAt" TIMESTAMP(3),
                           ADD COLUMN "supportAccessChangedBy" TEXT;
