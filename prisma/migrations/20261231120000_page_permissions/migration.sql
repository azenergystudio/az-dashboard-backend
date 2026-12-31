-- Permissions for the management pages added since the first permission list, so a
-- super admin can give each one to an organization admin (User Permissions).
-- Organizations, custom themes, data pages and user permissions stay super-admin only.
WITH new_perms(module, name, description, ord) AS (
  VALUES
    ('SETTINGS'::"PermissionModule", 'alert-rules.read',        'View alert rules (management page)', 1),
    ('SETTINGS'::"PermissionModule", 'alert-rules.create',      'Add / upload alert rules', 2),
    ('SETTINGS'::"PermissionModule", 'alert-rules.update',      'Edit alert rules', 3),
    ('SETTINGS'::"PermissionModule", 'alert-rules.delete',      'Delete alert rules', 4),
    ('FLOORS'::"PermissionModule",   'schematics.read',         'View schematics in management', 5),
    ('FLOORS'::"PermissionModule",   'schematics.create',       'Add schematics', 6),
    ('FLOORS'::"PermissionModule",   'schematics.update',       'Edit schematics (shapes, links, labels)', 7),
    ('FLOORS'::"PermissionModule",   'schematics.delete',       'Delete schematics', 8),
    ('FLOORS'::"PermissionModule",   'floor-plans.update',      'Edit floor plans (plan image and room shapes)', 9),
    ('IMPORTS'::"PermissionModule",  'calibrated-data.create',  'Upload calibrated energy performance (Baseline / ECM) data', 10),
    ('IMPORTS'::"PermissionModule",  'calibrated-data.update',  'Edit calibrated data', 11),
    ('IMPORTS'::"PermissionModule",  'live-data.create',        'Upload live data (API set-up and CSV)', 12),
    ('IMPORTS'::"PermissionModule",  'utility-data.create',     'Upload utility bills / data', 13),
    ('IMPORTS'::"PermissionModule",  'smart-import.execute',    'Use Smart Import', 14),
    ('IMPORTS'::"PermissionModule",  'bulk-import.execute',     'Use Bulk Import (never organizations)', 15)
)
INSERT INTO "Permission" ("id", "seqNo", "module", "name", "description", "isActive", "createdAt", "updatedAt")
SELECT 'perm_' || md5(n.name),
       (SELECT COALESCE(MAX("seqNo"), 0) FROM "Permission") + n.ord,
       n.module, n.name, n.description, true, NOW(), NOW()
FROM new_perms n
WHERE NOT EXISTS (SELECT 1 FROM "Permission" p WHERE p."name" = n.name);
