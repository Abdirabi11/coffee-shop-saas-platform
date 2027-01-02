import type { Request, Response } from "express";
import type { z } from "zod";
import { PlanService } from "../../services/billing/Plan.service.ts";
import { PlatformDirectoryService } from "../../services/superAdmin/PlatformDirectory.service.ts";
import type { tenantListSchema, userListSchema } from "../../validators/platformAdmin.validator.ts";

// Super admin only. The router applies authenticate, authorize("SUPER_ADMIN")
// and the validators; errors go to errorHandler.
const param = (req: Request, name: string) => String(req.params[name]);

// validateZod has put its parsed result in place of the raw query
const parsedQuery = <S extends z.ZodType>(req: Request) => req.query as unknown as z.output<S>;

export class PlatformDirectoryController {
    // GET /api/admin/platform/tenants?search=&status=&limit=&offset=
    static async listTenants(req: Request, res: Response) {
        res.json({ success: true, data: await PlatformDirectoryService.listTenants(parsedQuery<typeof tenantListSchema>(req)) });
    }

    // GET /api/admin/platform/tenants/:tenantUuid
    static async getTenant(req: Request, res: Response) {
        res.json({ success: true, data: await PlatformDirectoryService.getTenant(param(req, "tenantUuid")) });
    }

    // GET /api/admin/platform/users?search=&banned=&limit=&offset=
    static async listUsers(req: Request, res: Response) {
        res.json({ success: true, data: await PlatformDirectoryService.listUsers(parsedQuery<typeof userListSchema>(req)) });
    }

    // GET /api/admin/platform/plans
    static async listPlans(_req: Request, res: Response) {
        res.json({ success: true, data: await PlanService.listAllPlans() });
    }

    // PUT /api/admin/platform/plans/:planUuid/visibility  { isPublic }
    static async setPlanVisibility(req: Request, res: Response) {
        const data = await PlanService.setPlanVisibility({
            planUuid: param(req, "planUuid"), isPublic: req.body.isPublic, updatedBy: req.user!.userUuid,
        });
        res.json({ success: true, data });
    }

    // PUT /api/admin/platform/plans/:planUuid/quotas/:quotaKey  { limit }
    static async setPlanQuotaLimit(req: Request, res: Response) {
        const data = await PlanService.setPlanQuotaLimit({
            planUuid: param(req, "planUuid"), quotaKey: param(req, "quotaKey"), limit: req.body.limit, updatedBy: req.user!.userUuid,
        });
        res.json({ success: true, data });
    }
}
