-- Arabic interface option, switched on per organization by a super admin.
ALTER TABLE "Organization" ADD COLUMN "arabicEnabled" BOOLEAN NOT NULL DEFAULT false;
