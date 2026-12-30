import type { NextFunction, Request, Response } from "express";
import { findStoreInTenant } from "../../middlewares/auth.middleware.ts";
import { InventoryService, stockView } from "../../services/inventory/inventory.service.ts";
import { AppError } from "../../utils/AppError.ts";

// The store checkRole verified. Super admins skip that check, so the store is
// looked up in the tenant they named.
async function storeScope(req: Request) {
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    const store = req.store ?? (await findStoreInTenant(req, String(req.params.storeUuid)));
    if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
    return { tenantUuid: req.tenant.uuid, storeUuid: store.uuid };
}

const productScope = async (req: Request) => ({
    ...(await storeScope(req)),
    productUuid: String(req.params.productUuid),
});

export class InventoryController {

    // GET /api/inventory/stores/:storeUuid/items?status=&search=&cursor=&limit=
    static async listItems(req: Request, res: Response) {
        const data = await InventoryService.getStoreInventory({ ...(await storeScope(req)), ...req.query });
        return res.status(200).json({ success: true, ...data });
    }

    // PUT /api/inventory/stores/:storeUuid/items/:productUuid
    static async putItem(req: Request, res: Response) {
        const { item, created } = await InventoryService.putItem({
            ...(await productScope(req)),
            ...req.body,
            updatedBy: req.user!.userUuid,
        });
        return res.status(created ? 201 : 200).json({ success: true, data: item });
    }

    // DELETE /api/inventory/stores/:storeUuid/items/:productUuid
    static async stopTracking(req: Request, res: Response) {
        const item = await InventoryService.stopTracking({
            ...(await productScope(req)),
            updatedBy: req.user!.userUuid,
        });
        return res.status(200).json({ success: true, data: item });
    }

    // Supervisors record losses; anything that can add stock is a manager's.
    // Before the idempotency middleware, so a refusal isn't stored under the key.
    static requireAdjustRole(req: Request, _res: Response, next: NextFunction) {
        const managers = ["MANAGER", "ADMIN", "SUPER_ADMIN"];
        const isLoss = req.body.type === "WASTE" || req.body.type === "DAMAGE";
        if (!isLoss && !req.access?.roles.some((role) => managers.includes(role))) {
            throw new AppError(403, "INSUFFICIENT_ROLE", "Only a manager can make this kind of adjustment");
        }
        next();
    }

    // POST /api/inventory/stores/:storeUuid/items/:productUuid/adjust
    static async adjust(req: Request, res: Response) {
        const scope = await productScope(req);
        const { quantity, type, reason } = req.body;
        await InventoryService.assertProductInStore(scope);

        try {
            const item = await InventoryService.adjustStock({
                ...scope, quantity, type, reason, adjustedBy: req.user!.userUuid,
            });
            return res.status(200).json({ success: true, data: stockView(item) });
        } catch (error: unknown) {
            const code = error instanceof Error ? error.message : "";
            if (code === "INVENTORY_NOT_FOUND") {
                throw new AppError(404, code, "This product has no inventory record; create it first");
            }
            if (code === "INSUFFICIENT_STOCK") {
                throw new AppError(409, code, "This would take stock that is not there or is reserved for orders");
            }
            throw error;
        }
    }

    // GET /api/inventory/stores/:storeUuid/movements?productUuid=&from=&to=&cursor=&limit=
    static async listMovements(req: Request, res: Response) {
        const data = await InventoryService.listMovements({ ...(await storeScope(req)), ...req.query });
        return res.status(200).json({ success: true, ...data });
    }
}
