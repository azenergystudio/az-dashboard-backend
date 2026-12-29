-- Data pages: where a resource page sits (own page or under Energy) and whether it has a Dashboard card.
ALTER TABLE "ResourceType" ADD COLUMN IF NOT EXISTS "placement" TEXT NOT NULL DEFAULT 'main';
ALTER TABLE "ResourceType" ADD COLUMN IF NOT EXISTS "showOnDashboard" BOOLEAN NOT NULL DEFAULT true;
