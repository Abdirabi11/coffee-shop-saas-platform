import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { DailyReconciliationService } from "../../services/payment/DailyReconciliation.service.ts";

dayjs.extend(utc);
dayjs.extend(timezone);

// Local hour from which a store's previous day is reconciled: late card
// settlements and offline order syncs have landed by then
const RECONCILE_FROM_LOCAL_HOUR = 2;

// How far back to look for days that were missed, while the server was down
// or because a run failed
const CATCH_UP_DAYS = 31;

// Every calendar day of the store that is over and has no row, oldest first:
// from its first day, or CATCH_UP_DAYS back. Yesterday is always looked at.
async function daysToReconcile(store: { uuid: string; createdAt: Date }, tz: string, now: Date) {
    const yesterday = DailyReconciliationService.previousLocalDate(tz, now);
    const back = (days: number) => dayjs.utc(yesterday).subtract(days, "day").format("YYYY-MM-DD");
    const opened = dayjs(store.createdAt).tz(tz).format("YYYY-MM-DD");
    const dates = Array.from({ length: CATCH_UP_DAYS }, (_, i) => back(CATCH_UP_DAYS - 1 - i))
        .filter((date) => date >= opened || date === yesterday);

    const dateKeys = dates.map((date) => DailyReconciliationService.localDayWindow(tz, date).dateKey);
    const rows = await prisma.dailyReconciliation.findMany({
        where: { storeUuid: store.uuid, date: { in: dateKeys } },
        select: { date: true },
    });
    const done = new Set(rows.map(({ date }) => date.toISOString().slice(0, 10)));
    return dates.filter((date) => !done.has(date));
}

// Runs hourly. Each store's previous calendar day, in the store's own
// timezone, is reconciled once local time passes 02:00, so every store gets
// its day reconciled at about 02:00 where it is, whatever the server's zone.
// Earlier days that were missed are reconciled along with it.
// A day already reconciled is skipped (re-run one by hand with
// DailyReconciliationService.reconcileStoreDay).
export class DailyReconciliationJob {
    static cronSchedule = "5 * * * *";

    // storeUuids narrows the run to those stores (catch-up for a few stores)
    static async run(now: Date = new Date(), opts: { storeUuids?: string[] } = {}) {
        // Stores that are open, or were recently (a store shut down today
        // still had yesterday's sales)
        const recent = dayjs(now).subtract(3, "day").toDate();
        const stores = await prisma.store.findMany({
            where: {
                ...(opts.storeUuids && { uuid: { in: opts.storeUuids } }),
                OR: [
                    { status: "ACTIVE" },
                    { payments: { some: { createdAt: { gte: recent } } } },
                ],
            },
            select: { uuid: true, timezone: true, createdAt: true },
        });

        let reconciled = 0;
        let withVariance = 0;
        let skipped = 0;
        let failed = 0;

        for (const store of stores) {
            try {
                const tz = DailyReconciliationService.safeTimezone(store.timezone);
                if (dayjs(now).tz(tz).hour() < RECONCILE_FROM_LOCAL_HOUR) {
                    skipped++;
                    continue;
                }
                const dates = await daysToReconcile(store, tz, now);
                if (dates.length === 0) skipped++;
                for (const localDate of dates) {
                    // On its own: a day that fails is tried again next hour,
                    // and doesn't hold up the others
                    try {
                        const row = await DailyReconciliationService.reconcileStoreDay(store.uuid, localDate);
                        reconciled++;
                        if (row.hasVariance) withVariance++;
                    } catch (error: any) {
                        failed++;
                        logWithContext("error", "[DailyReconciliation] Day failed", {
                            storeUuid: store.uuid,
                            date: localDate,
                            error: error.message,
                        });
                    }
                }
            } catch (error: any) {
                failed++;
                logWithContext("error", "[DailyReconciliation] Store failed", {
                    storeUuid: store.uuid,
                    error: error.message,
                });
            }
        }

        if (reconciled > 0 || failed > 0) {
            logWithContext("info", "[DailyReconciliation] Completed", {
                stores: stores.length,
                reconciled,
                withVariance,
                skipped,
                failed,
            });
        }

        return { reconciled, withVariance, skipped, failed };
    }
}
