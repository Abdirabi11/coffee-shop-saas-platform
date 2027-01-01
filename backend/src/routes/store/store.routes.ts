import express from "express"
import { requireTenantContext } from "../../middlewares/requireTenantContext.middleware.ts";
import { authenticate, authorize, authorizeStore } from "../../middlewares/auth.middleware.ts";
import { StoreController } from "../../controllers/store/Store.controller.ts";
import { OnboardingController } from "../../controllers/tenant/Onboarding.controller.ts";
import { rateLimitByUser } from "../../middlewares/rateLimitByTenant.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";
import { deactivateStoreSchema, storeBulkHoursSchema, storeExceptionSchema, storeHoursSchema, storePricingSchema } from "../../validators/store.validator.ts";



const router = express.Router();
 
// All store routes require auth + tenant context
router.use(authenticate);
router.use(requireTenantContext);
router.use(rateLimitByUser({ points: 120, duration: 60, keyPrefix: "store" }));
 
// ─── Store List & Info ──────────────────────────────────────
// Tenant-wide list: tenant-level roles only (authorize). Everything under
// /:storeUuid is store scope (authorizeStore): the handler acts on that store.
router.get("/", authorize("OWNER", "ADMIN", "MANAGER"),  StoreController.listStores);
// New store in the caller's tenant: tenant admins only, within the plan's maxStores
router.post("/", authorize("OWNER", "TENANT_ADMIN"), OnboardingController.createStore);
router.get("/:storeUuid", authorizeStore("OWNER", "ADMIN", "MANAGER"),  StoreController.getStore);
// Profile and timezone: tenant admins, or the store's own ADMIN (as for hours)
router.patch("/:storeUuid", authorizeStore("OWNER", "ADMIN"), OnboardingController.updateStore);
// Tax and service charge rates, for new orders
router.patch("/:storeUuid/pricing", authorizeStore("OWNER", "ADMIN"), validateZod(storePricingSchema), StoreController.updatePricing);
// Close for business and open again. Full login only: a
// POS token (PIN unlock) is refused outside the till's own paths.
router.post("/:storeUuid/deactivate", authorizeStore("OWNER", "ADMIN"), validateZod(deactivateStoreSchema), StoreController.deactivate);
router.post("/:storeUuid/reactivate", authorizeStore("OWNER", "ADMIN"), StoreController.reactivate);
router.get("/:storeUuid/hours/status/public", StoreController.getOpenStatus);

 
// ─── Dashboard & Metrics (MANAGER+) ────────────────────────
router.get("/:storeUuid/dashboard", authorizeStore("OWNER", "ADMIN", "MANAGER"),  StoreController.getDashboard);
router.get("/:storeUuid/metrics/today", authorizeStore("OWNER", "ADMIN", "MANAGER"),  StoreController.getTodayMetrics);
router.get("/:storeUuid/metrics/range", authorizeStore("OWNER", "ADMIN", "MANAGER"),  StoreController.getMetricsRange);
router.get("/:storeUuid/orders/active", authorizeStore("OWNER", "ADMIN", "MANAGER", "CASHIER"), StoreController.getActiveOrders);
 
// ─── Store Hours ────────────────────────────────────────────
router.get("/:storeUuid/hours", authorizeStore("OWNER", "ADMIN", "MANAGER"),  StoreController.getHours);
router.get("/:storeUuid/hours/status", authorizeStore("OWNER", "ADMIN", "MANAGER", "CASHIER"), StoreController.getOpenStatus);
router.put("/:storeUuid/hours", authorizeStore("OWNER", "ADMIN"), validateZod(storeHoursSchema), StoreController.setHours);
router.put("/:storeUuid/hours/bulk", authorizeStore("OWNER", "ADMIN"), validateZod(storeBulkHoursSchema), StoreController.setBulkHours);
 
// ─── Hour Exceptions (holidays, closures) ───────────────────
router.get("/:storeUuid/hours/exceptions", authorizeStore("OWNER", "ADMIN", "MANAGER"), StoreController.getExceptions);
router.post("/:storeUuid/hours/exceptions", authorizeStore("OWNER", "ADMIN"), validateZod(storeExceptionSchema), StoreController.addException);
router.delete("/:storeUuid/hours/exceptions/:exceptionUuid", authorizeStore("OWNER", "ADMIN"), StoreController.removeException);
 
export default router;