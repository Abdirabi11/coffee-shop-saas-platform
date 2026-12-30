import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MenuService } from "../../services/menu/menu.service.ts";

// Stores loaded at once: each load is a large query, and orders share the pool
const CONCURRENCY = 5;

//Warm up menu cache for all active stores
//Runs every 6 hours
export class MenuCacheWarmupJob{
    static async run(){
        logWithContext("info", "[MenuCacheWarmup] Starting warmup");

        try {
            // Get all active stores
            const stores = await prisma.store.findMany({
                where: {
                    active: true,
                },
                select: {
                    uuid: true,
                    tenantUuid: true,
                },
            });
        
            let warmedUp = 0;
            let failed = 0;
    
            for (let i = 0; i < stores.length; i += CONCURRENCY) {
                await Promise.all(stores.slice(i, i + CONCURRENCY).map(async (store) => {
                    try {
                        // Both cached variants, as MenuCacheService.prewarmCache
                        for (const includeUnavailable of [false, true]) {
                            await MenuService.getStoreMenu({
                                tenantUuid: store.tenantUuid,
                                storeUuid: store.uuid,
                                includeUnavailable,
                            });
                        }
                        warmedUp++;
                    } catch (error: any) {
                        failed++;
                        logWithContext("error", "[MenuCacheWarmup] Failed to warm up cache", {
                            storeUuid: store.uuid,
                            error: error.message,
                        });
                    }
                }));
            }

            logWithContext("info", "[MenuCacheWarmup] Warmup completed", {
                total: stores.length,
                warmedUp,
                failed,
            });

            return { warmedUp, failed };
        } catch (error: any) {
            logWithContext("error", "[MenuCacheWarmup] Job failed", {
                error: error.message,
            });
            throw error;
        }
    }
}
