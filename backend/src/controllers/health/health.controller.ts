import type { Request, Response } from "express";
import { HealthService } from "../../services/health/Health.service.ts";
import { AppError } from "../../utils/AppError.ts";

// Public, so the answers say nothing about versions, configuration or which
// dependency is down (that is in the log)
export class HealthController {
    // The process is up and answering
    static live(_req: Request, res: Response) {
        res.set("Cache-Control", "no-store").json({ success: true, status: "ok" });
    }

    // It can serve traffic: the database and Redis answer
    static async ready(_req: Request, res: Response) {
        res.set("Cache-Control", "no-store");
        if (!(await HealthService.isReady())) {
            throw new AppError(503, "NOT_READY", "The service is not ready");
        }
        res.json({ success: true, status: "ready" });
    }
}
