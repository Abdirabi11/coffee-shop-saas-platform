import type { Request, Response } from "express";
import { findStoreInTenant } from "../../middlewares/auth.middleware.ts";
import { KitchenTicketService, type KitchenStatus } from "../../services/realtime/KitchenTicket.service.ts";
import { AppError } from "../../utils/AppError.ts";

export class KitchenController {
    // GET /api/kitchen/stores/:storeUuid/tickets
    static async listTickets(req: Request<{ storeUuid: string }>, res: Response) {
        const tenantUuid = req.tenant?.uuid;
        // Only a super admin gets here without one
        if (!tenantUuid) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to specify the tenant");

        // checkRole sets req.store once verified, but lets a super admin past
        const store = req.store ?? (await findStoreInTenant(req as unknown as Request, req.params.storeUuid));
        if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");

        const tickets = await KitchenTicketService.forStore({
            tenantUuid,
            storeUuid: store.uuid,
            // Parsed by validateZod
            statuses: req.query.status as unknown as KitchenStatus[],
        });

        res.set("Cache-Control", "no-store");
        res.status(200).json({ success: true, data: { tickets, serverTime: new Date() } });
    }
}
