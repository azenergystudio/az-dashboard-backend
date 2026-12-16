-- Organization branding: show the client logo / name in the sidebar.
ALTER TABLE "Organization" ADD COLUMN "useOwnBranding" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Organization" ADD COLUMN "brandName" TEXT;
