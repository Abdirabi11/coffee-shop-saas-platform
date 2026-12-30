import express from "express";
import { InventoryController } from "../../controllers/inventory/Inventory.controller.ts";
import { authenticate } from "../../middlewares/auth.middleware.ts";
import { checkRole } from "../../middlewares/checkRole.middleware.ts";
import { idempotencyMiddleware } from "../../middlewares/idempotency.middleware.ts";
import { rateLimitByUser } from "../../middlewares/rateLimitByTenant.middleware.ts";
import { requireTenantContext } from "../../middlewares/requireTenantContext.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";
import { adjustStockSchema, listItemsSchema, listMovementsSchema, putItemSchema } from "../../validators/inventory.validator.ts";

const router = express.Router();

router.use(authenticate);
router.use(requireTenantContext);
router.use(rateLimitByUser({ points: 120, duration: 60, keyPrefix: "inventory" }));

// Roles are checked at the store in the path, which every query is scoped to.
// STORE_MANAGER counts as MANAGER, the owner and tenant admins as ADMIN.
const MANAGERS = ["MANAGER", "ADMIN"];
const SUPERVISORS = ["SHIFT_SUPERVISOR", ...MANAGERS];

router.get("/stores/:storeUuid/items", checkRole(SUPERVISORS), validateZod(listItemsSchema, "query"), InventoryController.listItems);
router.get("/stores/:storeUuid/movements", checkRole(SUPERVISORS), validateZod(listMovementsSchema, "query"), InventoryController.listMovements);

router.put("/stores/:storeUuid/items/:productUuid", checkRole(MANAGERS), validateZod(putItemSchema), InventoryController.putItem);
router.delete("/stores/:storeUuid/items/:productUuid", checkRole(MANAGERS), InventoryController.stopTracking);
router.post(
    "/stores/:storeUuid/items/:productUuid/adjust",
    checkRole(SUPERVISORS),
    validateZod(adjustStockSchema),
    InventoryController.requireAdjustRole,
    idempotencyMiddleware,
    InventoryController.adjust
);

export default router;
