import { Router, type NextFunction, type Request, type Response } from "express";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { requireTenantHeader } from "../../middlewares/menu/requireTenantHeader.middleware.ts";
import { rateLimitByTenant } from "../../middlewares/rateLimitByTenant.middleware.ts";
import { CategoryCacheService } from "../../services/category/CategoryCache.service.ts";
import { StoreStatusService } from "../../services/store/StoreStatus.service.ts";
import { AppError } from "../../utils/AppError.ts";

const router = Router();

// Rate limiting (60 requests per minute per IP)
router.use(rateLimitByTenant({ points: 60, duration: 60 }));

// This route used to read x-tenant-id. Accepted for one more release, then
// this goes, along with the header in server.ts's CORS list.
function acceptOldTenantHeader(req: Request, _res: Response, next: NextFunction) {
    const old = req.headers["x-tenant-id"];
    if (old && !req.headers["x-tenant-uuid"]) {
        logWithContext("warn", "[PublicCategories] x-tenant-id is deprecated: send x-tenant-uuid", {
            storeUuid: req.params.storeUuid,
            userAgent: req.get("user-agent"),
        });
        req.headers["x-tenant-uuid"] = old;
    }
    next();
}

// GET /api/public/categories/:storeUuid
// Get categories for store (PUBLIC - no auth)
router.get("/:storeUuid", acceptOldTenantHeader, requireTenantHeader, async (req, res) => {
    const tenantUuid = req.tenantUuid!; // set by requireTenantHeader
    const storeUuid = String(req.params.storeUuid);
    if (!(await StoreStatusService.belongsToTenant(storeUuid, tenantUuid))) {
        throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
    }

    const categories = await CategoryCacheService.getCategories({ tenantUuid, storeUuid, includeChildren: true });
    return res.status(200).json({ success: true, categories });
});

export default router;
