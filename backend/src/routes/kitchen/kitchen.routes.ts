import express from "express";
import { z } from "zod";
import { KitchenController } from "../../controllers/kitchen/Kitchen.controller.ts";
import { authenticate } from "../../middlewares/auth.middleware.ts";
import { checkRole } from "../../middlewares/checkRole.middleware.ts";
import { requireTenantContext } from "../../middlewares/requireTenantContext.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";
import { KITCHEN_STATUSES } from "../../services/realtime/KitchenTicket.service.ts";

const router = express.Router();

router.use(authenticate);
router.use(requireTenantContext);

// Never add "STAFF": it is also the tenant role every customer holds
const KITCHEN_ROLES = [
    "BARISTA", "KITCHEN_STAFF", "CASHIER", "SHIFT_SUPERVISOR",
    "MANAGER", "REGIONAL_MANAGER", "ADMIN", "TENANT_ADMIN",
];

// ?status=PAID,READY; all kitchen statuses when left out
const ticketsQuery = z.object({
    status: z.string().optional()
        .transform((value) => value?.split(",") ?? [...KITCHEN_STATUSES])
        .pipe(z.array(z.enum(KITCHEN_STATUSES))),
});

// What a kitchen screen loads on start and on every reconnect
router.get(
    "/stores/:storeUuid/tickets",
    checkRole(KITCHEN_ROLES),
    validateZod(ticketsQuery, "query"),
    KitchenController.listTickets
);

export default router;
