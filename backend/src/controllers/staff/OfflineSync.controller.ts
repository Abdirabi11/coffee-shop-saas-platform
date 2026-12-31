import type { Request, Response } from "express";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { AppError } from "../../utils/AppError.ts";
import { clientIp } from "../../utils/clientIp.ts";
import { offlineSyncSchema } from "../../validators/sync.validator.ts";
import { OfflineSyncService } from "../../services/staff/OfflineSync.service.ts";


export class OfflineSyncController {
  
    //GET /api/offline/sync-package
    static async getSyncPackage(req: Request, res: Response) {
        try {
            const userUuid = req.user!.userUuid;
            const { storeUuid } = req.query;

            if (!storeUuid) {
                return res.status(400).json({
                error: "VALIDATION_ERROR",
                message: "storeUuid is required",
                });
            }

            const tenantUuid = req.tenant?.uuid;
            if (!tenantUuid) {
                return res.status(400).json({
                    error: "TENANT_CONTEXT_REQUIRED",
                    message: "Tenant context is required",
                });
            }

            const packageData = await OfflineSyncService.prepareOfflinePackage({
                tenantUuid,
                userUuid,
                storeUuid: storeUuid as string,
            });

            return res.status(200).json({
                success: true,
                data: packageData,
            });

        } catch (error: any) {
            if (error instanceof AppError) throw error;
            if (error.message === "STORE_INACTIVE") {
                return res.status(409).json({ error: "STORE_INACTIVE", message: "This store is not operating" });
            }
            if (error.message === "STORE_ACCESS_DENIED") {
                return res.status(403).json({ error: "STORE_ACCESS_DENIED" });
            }

            logWithContext("error", "[OfflineSync] Failed to prepare package", {
                error: error.message,
            });

            return res.status(500).json({
                error: "INTERNAL_SERVER_ERROR",
                message: error.message,
            });
        }
    }

    // POST /api/staff/offline/sync
    // Body: { storeUuid, actions: [{ clientActionUuid, type, timestamp, deviceId?, actorUserUuid?, data? }] }
    // (offlineActionSchema). Results echo clientActionUuid: "synced" and
    // "conflict" are final and replayed for 7 days, "error" recorded nothing.
    static async syncActions(req: Request, res: Response) {
        try {
            const userUuid = req.user!.userUuid;
            const parsed = offlineSyncSchema.safeParse(req.body);
            if (!parsed.success) {
                throw new AppError(400, "VALIDATION_ERROR", "storeUuid and actions array are required",
                    parsed.error.issues.map((issue) => ({ field: issue.path.join("."), message: issue.message })));
            }
            const { storeUuid, actions } = parsed.data;

            const tenantUuid = req.tenant?.uuid;
            if (!tenantUuid) {
                return res.status(400).json({
                    error: "TENANT_CONTEXT_REQUIRED",
                    message: "Tenant context is required",
                });
            }

            const results = await OfflineSyncService.syncOfflineActions({
                tenantUuid,
                userUuid,
                storeUuid,
                posStoreUuid: req.user!.scope === "pos" ? req.user!.storeUuid : undefined,
                actions,
                ipAddress: clientIp(req),
                userAgent: req.get("user-agent") ?? "unknown",
            });

            return res.status(200).json({
                success: true,
                results,
            });

        } catch (error: any) {
            if (error instanceof AppError) throw error;
            if (error.message === "STORE_INACTIVE") {
                return res.status(409).json({ error: "STORE_INACTIVE", message: "This store is not operating" });
            }
            if (error.message === "STORE_ACCESS_DENIED") {
                return res.status(403).json({ error: "STORE_ACCESS_DENIED" });
            }

            logWithContext("error", "[OfflineSync] Sync failed", {
                error: error.message,
            });

            return res.status(500).json({
                error: "INTERNAL_SERVER_ERROR",
                message: error.message,
            });
        }
    }
}