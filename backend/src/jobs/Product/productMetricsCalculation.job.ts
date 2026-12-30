import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { storeDaysDue, type StoreDay } from "../Analytics/storeDays.ts";

// Stock is only known as of now. Near the end of the day that is the day's
// closing stock; for an older day (recompute, backfill) it isn't.
const STOCK_FRESH_MS = 12 * 60 * 60 * 1000;

// Runs hourly. Writes ProductDailyMetrics for each store's previous local
// calendar days (see storeDaysDue), over the completed orders created that day.
export class ProductMetricsCalculationJob{
    static async run(now: Date = new Date(), opts: { storeUuids?: string[]; localDate?: string } = {}) {
        const days = await storeDaysDue(now, opts);

        let computed = 0;
        let failed = 0;
        for (const day of days) {
            try {
                await this.calculateStoreDay(day, now);
                computed++;
            } catch (error: any) {
                failed++;
                logWithContext("error", "[ProductMetrics] Store day failed", {
                    storeUuid: day.storeUuid,
                    date: day.localDate,
                    error: error.message,
                });
            }
        }

        if (days.length > 0) {
            logWithContext("info", "[ProductMetrics] Completed", { storeDays: days.length, computed, failed });
        }
        return { computed, failed };
    }

    // One statement for the whole store. A row for every active product, sold
    // or not, plus any product that sold or already has a row for the day, so
    // recomputing also corrects a row whose sales have since gone.
    //
    // OrderItem.subtotal is before the item's share of the discount and
    // finalPrice after it, both without tax (OrderPricingService). Bounds are
    // UTC wall time cast to timestamp, as in avgPrepMinutes.
    static async calculateStoreDay(day: StoreDay, now: Date = new Date()) {
        const { tenantUuid, storeUuid } = day;
        const stockIsFresh = now.getTime() - day.end.getTime() < STOCK_FRESH_MS;

        return prisma.$executeRaw`
            WITH sold AS (
                SELECT i."productUuid",
                       SUM(i."quantity")::int AS quantity,
                       COUNT(DISTINCT i."orderUuid")::int AS orders,
                       SUM(i."subtotal")::int AS gross,
                       SUM(i."finalPrice")::int AS net
                FROM "OrderItem" i
                JOIN "Order" o ON o."uuid" = i."orderUuid"
                WHERE o."tenantUuid" = ${tenantUuid}
                  AND o."storeUuid" = ${storeUuid}
                  AND o."status" = 'COMPLETED'
                  AND o."createdAt" >= ${day.start.toISOString()}::timestamp
                  AND o."createdAt" < ${day.end.toISOString()}::timestamp
                GROUP BY i."productUuid"
            )
            INSERT INTO "ProductDailyMetrics" (
                "uuid", "tenantUuid", "storeUuid", "productUuid", "date",
                "quantitySold", "ordersCount", "revenueGross", "revenueNet", "avgSellingPrice",
                "stockAtEnd", "calculatedAt", "createdAt"
            )
            SELECT gen_random_uuid()::text, p."tenantUuid", p."storeUuid", p."uuid", ${day.dateKey.toISOString()}::timestamp,
                   COALESCE(s.quantity, 0), COALESCE(s.orders, 0), COALESCE(s.gross, 0), COALESCE(s.net, 0),
                   COALESCE(ROUND(s.gross::numeric / NULLIF(s.quantity, 0))::int, 0),
                   CASE WHEN ${stockIsFresh} THEN inv."currentStock" END,
                   now() AT TIME ZONE 'UTC', now() AT TIME ZONE 'UTC'
            FROM "Product" p
            LEFT JOIN sold s ON s."productUuid" = p."uuid"
            LEFT JOIN "InventoryItem" inv ON inv."productUuid" = p."uuid" AND inv."storeUuid" = p."storeUuid"
            WHERE p."tenantUuid" = ${tenantUuid}
              AND p."storeUuid" = ${storeUuid}
              AND (
                  (p."isActive" AND NOT p."isDeleted")
                  OR s."productUuid" IS NOT NULL
                  OR EXISTS (
                      SELECT 1 FROM "ProductDailyMetrics" m
                      WHERE m."productUuid" = p."uuid" AND m."date" = ${day.dateKey.toISOString()}::timestamp
                  )
              )
            ON CONFLICT ("tenantUuid", "productUuid", "storeUuid", "date") DO UPDATE SET
                "quantitySold" = EXCLUDED."quantitySold",
                "ordersCount" = EXCLUDED."ordersCount",
                "revenueGross" = EXCLUDED."revenueGross",
                "revenueNet" = EXCLUDED."revenueNet",
                "avgSellingPrice" = EXCLUDED."avgSellingPrice",
                "stockAtEnd" = COALESCE(EXCLUDED."stockAtEnd", "ProductDailyMetrics"."stockAtEnd"),
                "calculatedAt" = EXCLUDED."calculatedAt"
        `;
    }
}
