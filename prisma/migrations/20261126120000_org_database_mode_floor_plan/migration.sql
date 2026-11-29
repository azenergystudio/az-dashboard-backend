-- CreateEnum
CREATE TYPE "DatabaseMode" AS ENUM ('SHARED', 'DEDICATED');

-- AlterTable
ALTER TABLE "Organization"
  ADD COLUMN "databaseMode" "DatabaseMode" NOT NULL DEFAULT 'SHARED',
  ADD COLUMN "databaseName" TEXT,
  ADD COLUMN "databaseStatus" TEXT,
  ADD COLUMN "databaseProvisionedAt" TIMESTAMP(3),
  ADD COLUMN "databaseSyncedAt" TIMESTAMP(3),
  ADD COLUMN "databaseLastError" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Organization_databaseName_key" ON "Organization"("databaseName");

-- AlterTable
ALTER TABLE "Floor"
  ADD COLUMN "planImagePath" TEXT,
  ADD COLUMN "planImageMime" TEXT,
  ADD COLUMN "planImageWidth" DOUBLE PRECISION,
  ADD COLUMN "planImageHeight" DOUBLE PRECISION;
