-- Predicted-data categories (Baseline, Reference, ECM1 …) and custom colour themes.

CREATE TABLE "PredictedCategory" (
    "id" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "description" TEXT,
    "isBaseline" BOOLEAN NOT NULL DEFAULT false,
    "energyScenarioType" TEXT NOT NULL DEFAULT 'CATEGORY',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "PredictedCategory_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PredictedCategory_buildingId_code_key" ON "PredictedCategory"("buildingId", "code");
CREATE INDEX "PredictedCategory_buildingId_idx" ON "PredictedCategory"("buildingId");
ALTER TABLE "PredictedCategory" ADD CONSTRAINT "PredictedCategory_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "PredictedCategoryData" (
    "id" BIGSERIAL NOT NULL,
    "categoryId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "entityType" "AssetKind" NOT NULL,
    "entityId" TEXT NOT NULL,
    "deviceId" TEXT,
    "equipmentId" TEXT,
    "parameterId" TEXT NOT NULL,
    "recordedAt" TIMESTAMP(3) NOT NULL,
    "value" DOUBLE PRECISION NOT NULL,
    "source" "DataSource" NOT NULL DEFAULT 'IMPORT',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PredictedCategoryData_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "PredictedCategoryData_categoryId_entityId_parameterId_recordedAt_key" ON "PredictedCategoryData"("categoryId", "entityId", "parameterId", "recordedAt");
CREATE INDEX "PredictedCategoryData_buildingId_categoryId_recordedAt_idx" ON "PredictedCategoryData"("buildingId", "categoryId", "recordedAt");
CREATE INDEX "PredictedCategoryData_entityId_parameterId_recordedAt_idx" ON "PredictedCategoryData"("entityId", "parameterId", "recordedAt");
ALTER TABLE "PredictedCategoryData" ADD CONSTRAINT "PredictedCategoryData_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "PredictedCategory"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedCategoryData" ADD CONSTRAINT "PredictedCategoryData_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedCategoryData" ADD CONSTRAINT "PredictedCategoryData_deviceId_fkey" FOREIGN KEY ("deviceId") REFERENCES "Device"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedCategoryData" ADD CONSTRAINT "PredictedCategoryData_equipmentId_fkey" FOREIGN KEY ("equipmentId") REFERENCES "Equipment"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "PredictedCategoryData" ADD CONSTRAINT "PredictedCategoryData_parameterId_fkey" FOREIGN KEY ("parameterId") REFERENCES "Parameter"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "EnergyScenario" ADD COLUMN "categoryId" TEXT;
ALTER TABLE "EnergyScenario" ADD CONSTRAINT "EnergyScenario_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "PredictedCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "PredictedDataset" ADD COLUMN "categoryId" TEXT;

CREATE TABLE "CustomTheme" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "light" JSONB NOT NULL,
    "dark" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CustomTheme_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "CustomTheme_name_key" ON "CustomTheme"("name");

-- Existing data: the calibrated model and all device / equipment / water values = "Baseline".
INSERT INTO "PredictedCategory" ("id", "buildingId", "name", "code", "description", "isBaseline", "energyScenarioType", "sortOrder", "updatedAt")
SELECT 'pc' || replace(gen_random_uuid()::text, '-', ''), b."id", 'Baseline', 'BASELINE',
       'Calibrated energy model of the building as it is.', true, 'PROPOSED', 0, CURRENT_TIMESTAMP
FROM "Building" b
WHERE EXISTS (SELECT 1 FROM "PredictedData" d WHERE d."buildingId" = b."id")
   OR EXISTS (SELECT 1 FROM "EnergyScenario" s WHERE s."buildingId" = b."id");

-- The old reference model (scenarioType BASELINE, e.g. ASHRAE 90.1) = "Reference".
INSERT INTO "PredictedCategory" ("id", "buildingId", "name", "code", "description", "isBaseline", "energyScenarioType", "sortOrder", "updatedAt")
SELECT 'pc' || replace(gen_random_uuid()::text, '-', ''), b."id", 'Reference', 'REFERENCE',
       'Reference design model used to calculate savings.', false, 'BASELINE', 1, CURRENT_TIMESTAMP
FROM "Building" b
WHERE EXISTS (SELECT 1 FROM "EnergyScenario" s WHERE s."buildingId" = b."id" AND s."scenarioType" = 'BASELINE');

UPDATE "EnergyScenario" s SET "categoryId" = c."id"
FROM "PredictedCategory" c
WHERE c."buildingId" = s."buildingId" AND c."energyScenarioType" = s."scenarioType";
