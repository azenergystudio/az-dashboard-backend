-- Organization branding in the browser tab: its own icon (favicon) and tab title.
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "webIcon" TEXT;
ALTER TABLE "Organization" ADD COLUMN IF NOT EXISTS "webTitle" TEXT;
