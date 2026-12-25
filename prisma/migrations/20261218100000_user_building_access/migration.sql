-- Building-level access for users with the USER role.
CREATE TABLE "UserBuilding" (
    "userId" TEXT NOT NULL,
    "buildingId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "UserBuilding_pkey" PRIMARY KEY ("userId", "buildingId")
);
CREATE INDEX "UserBuilding_buildingId_idx" ON "UserBuilding"("buildingId");
ALTER TABLE "UserBuilding" ADD CONSTRAINT "UserBuilding_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "UserBuilding" ADD CONSTRAINT "UserBuilding_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "Building"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Keep today's access: every existing USER gets the buildings of their organization.
INSERT INTO "UserBuilding" ("userId", "buildingId")
SELECT u."id", b."id"
FROM "User" u
JOIN "Role" r ON r."id" = u."roleId" AND r."name" = 'USER'
JOIN "Building" b ON b."organizationId" = u."organizationId"
ON CONFLICT DO NOTHING;
