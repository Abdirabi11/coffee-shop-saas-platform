-- Data only: no table, column or index changes. Safe to run twice.

-- 1. Drawer rights for the store roles that handle cash. The API never set
--    these flags, so false here is the column default and not a decision.
--    BARISTA, KITCHEN_STAFF and STAFF rows are left alone.
--
-- Affected rows:
--   SELECT "role", count(*) FROM "UserStore"
--   WHERE "role" IN ('CASHIER', 'SHIFT_SUPERVISOR', 'STORE_MANAGER', 'MANAGER', 'ADMIN')
--     AND NOT ("canOpenDrawer" AND "canCloseDrawer")
--   GROUP BY "role";
UPDATE "UserStore"
SET "canOpenDrawer" = true,
    "canCloseDrawer" = true,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "role" IN ('CASHIER', 'SHIFT_SUPERVISOR', 'STORE_MANAGER', 'MANAGER', 'ADMIN')
  AND NOT ("canOpenDrawer" AND "canCloseDrawer");

-- 2. A store assignment for every tenant owner at each of their stores that
--    has none, as createStore now makes. An existing row, active or not, is
--    kept. The oldest store becomes primary if the owner has no primary store
--    in this tenant. Owners with no TenantUser row get a null tenantUserUuid.
--
-- Affected rows:
--   SELECT t."uuid" AS tenant, s."uuid" AS store, t."ownerUuid" AS owner
--   FROM "Store" s JOIN "Tenant" t ON t."uuid" = s."tenantUuid"
--   WHERE s."deletedAt" IS NULL
--     AND NOT EXISTS (SELECT 1 FROM "UserStore" us
--                     WHERE us."userUuid" = t."ownerUuid" AND us."storeUuid" = s."uuid");
INSERT INTO "UserStore" (
    "uuid", "userUuid", "storeUuid", "tenantUserUuid", "tenantUuid", "role", "isPrimary",
    "canAccessPOS", "canOpenDrawer", "canCloseDrawer", "canManageStaff", "updatedAt"
)
SELECT
    gen_random_uuid()::text,
    t."ownerUuid",
    s."uuid",
    tu."uuid",
    t."uuid",
    'ADMIN',
    row_number() OVER (PARTITION BY t."uuid" ORDER BY s."createdAt", s."uuid") = 1
        AND NOT EXISTS (
            SELECT 1 FROM "UserStore" p
            WHERE p."userUuid" = t."ownerUuid" AND p."tenantUuid" = t."uuid" AND p."isPrimary"
        ),
    true, true, true, true,
    CURRENT_TIMESTAMP
FROM "Store" s
JOIN "Tenant" t ON t."uuid" = s."tenantUuid"
LEFT JOIN "TenantUser" tu ON tu."tenantUuid" = t."uuid" AND tu."userUuid" = t."ownerUuid"
WHERE s."deletedAt" IS NULL
  AND NOT EXISTS (
      SELECT 1 FROM "UserStore" us
      WHERE us."userUuid" = t."ownerUuid" AND us."storeUuid" = s."uuid"
  );
