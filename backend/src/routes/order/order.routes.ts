import express from "express"
import { z } from "zod";
import { OrderController } from "../../controllers/order/Order.controller.ts";
import { authenticate, authorizeOrder, authorizeStore, requireStoreAccess } from "../../middlewares/auth.middleware.ts";
import { rateLimitByTenant } from "../../middlewares/rateLimitByTenant.middleware.ts";
import { requireTenantContext } from "../../middlewares/requireTenantContext.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";

const WRITE_METHODS = ["POST", "PUT", "PATCH", "DELETE"];

// PAID and PAYMENT_FAILED are set only by the payment flow
const updateStatusBody = z.object({
  status: z.enum(["PREPARING", "READY", "COMPLETED", "CANCELLED"]),
  reason: z.string().max(500).optional(),
  notes: z.string().max(1000).optional(),
});

const router = express.Router();

router.use(authenticate);
router.use(requireTenantContext);

// Burst protection, writes only: a screen that reconnects refetches several
// lists at once, and that must not use up the taps that follow
router.use(rateLimitByTenant({ points: 20, duration: 10, keyPrefix: "order:burst", methods: WRITE_METHODS }));

// Per user within the tenant. Reads are generous so kitchen display / order
// screen polling doesn't starve writes; writes are capped separately.
router.use(rateLimitByTenant({ points: 300, duration: 60, keyPrefix: "order:read", methods: ["GET"] }));
router.use(rateLimitByTenant({ points: 60, duration: 60, keyPrefix: "order:write", methods: WRITE_METHODS }));

// Create / list / stats / active take the store from the request (body or
// ?storeUuid=) and the handlers scope their data to it, so store roles count
// there (authorizeStore). Without a store only tenant-level roles apply.

//Create order
router.post(
  "/",
  authorizeStore("CUSTOMER", "CASHIER", "MANAGER", "TENANT_ADMIN",  "ADMIN"),
  OrderController.create
);

//List orders
router.get(
  "/",
  authorizeStore("CUSTOMER", "CASHIER", "MANAGER", "TENANT_ADMIN", "ADMIN"),
  OrderController.list
);

// 📊 ANALYTICS & REPORTING

//Get order statistics
router.get(
  "/stats",
  authorizeStore("MANAGER", "TENANT_ADMIN", "ADMIN"),
  // requireStoreAccess,
  OrderController.getStats
);

//Get active orders. Full orders with customer contact data, so not for
//BARISTA or KITCHEN_STAFF: the kitchen display loads /api/kitchen instead
router.get(
  "/active",
  authorizeStore("CASHIER", "SHIFT_SUPERVISOR", "MANAGER", "TENANT_ADMIN", "ADMIN"),
  // requireStoreAccess,
  OrderController.getActive
);

// Routes on a single order use authorizeOrder: staff roles are checked at
// the order's own store, and CUSTOMER only passes for the order's customer.

//Get single order
router.get(
  "/:orderUuid",
  authorizeOrder("CUSTOMER", "CASHIER", "SHIFT_SUPERVISOR", "MANAGER", "TENANT_ADMIN", "ADMIN"),
  OrderController.getOne
);

//Get order timeline
router.get(
  "/:orderUuid/timeline",
  authorizeOrder("CUSTOMER", "CASHIER", "SHIFT_SUPERVISOR", "MANAGER", "TENANT_ADMIN", "ADMIN"),
  OrderController.getTimeline
);

//Update order status. Never add "STAFF" here: it is also the tenant role
//every customer holds. Who may cancel is narrower: see the controller
router.patch(
  "/:orderUuid/status",
  authorizeOrder("CASHIER", "BARISTA", "KITCHEN_STAFF", "SHIFT_SUPERVISOR", "MANAGER", "ADMIN", "TENANT_ADMIN"),
  validateZod(updateStatusBody),
  OrderController.updateStatus
);

//Cancel order
router.post(
  "/:orderUuid/cancel",
  authorizeOrder("CUSTOMER", "MANAGER", "TENANT_ADMIN", "ADMIN"),
  OrderController.cancel
);

//Add item to order (before payment)
router.post(
  "/:orderUuid/items",
  authorizeOrder("CUSTOMER", "CASHIER", "MANAGER", "ADMIN"),
  OrderController.addItem
);

//Remove item from order (before payment)
router.delete(
  "/:orderUuid/items/:itemUuid",
  authorizeOrder("CUSTOMER", "CASHIER", "MANAGER", "ADMIN"),
  OrderController.removeItem
);



export default router;