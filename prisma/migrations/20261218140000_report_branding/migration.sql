-- PDF reports: optional AZ Energy Studio watermark and rights line per organization.
ALTER TABLE "Organization" ADD COLUMN "reportBranding" BOOLEAN NOT NULL DEFAULT false;
