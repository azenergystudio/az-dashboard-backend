-- The AI page, "Ask AI" and "Run diagnosis" need the ai.chat permission.
-- Give it to organization admins and users by default; a super admin can
-- remove it per role (Role Permissions) or per person (Users → Assign permissions).
INSERT INTO "RolePermission" ("id", "roleId", "permissionId", "createdAt")
SELECT 'rp_ai_' || md5(r."id" || p."id"), r."id", p."id", NOW()
FROM "Role" r
JOIN "Permission" p ON p."name" = 'ai.chat'
WHERE r."name" IN ('ORGANIZATION_ADMIN', 'USER')
ON CONFLICT ("roleId", "permissionId") DO NOTHING;
