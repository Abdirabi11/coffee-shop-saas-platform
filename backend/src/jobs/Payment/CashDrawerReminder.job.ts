import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { AlertDedupService } from "../../services/alerts/AlertDedup.service.ts";
import { DailyReconciliationService } from "../../services/payment/DailyReconciliation.service.ts";
import { storeLocalTime } from "../../utils/date.ts";

export class CashDrawerReminderJob {
    static cronSchedule = "30 * * * *";
 
    static async run(now: Date = new Date()) {
        logWithContext("info", "[CashDrawerReminder] Starting");
    
        const cutoff = new Date(now.getTime() - 12 * 60 * 60 * 1000);
    
        const openDrawers = await prisma.cashDrawer.findMany({
            where: {
                status: "OPEN",
                // Not every way of opening a drawer sets sessionStart
                OR: [
                    { sessionStart: { lt: cutoff } },
                    { sessionStart: null, openedAt: { lt: cutoff } },
                ],
            },
            select: {
                uuid: true,
                tenantUuid: true,
                storeUuid: true,
                terminalId: true,
                sessionStart: true,
                openedAt: true,
                store: { select: { timezone: true } },
            },
        });
    
        let alertsCreated = 0;
    
        for (const drawer of openDrawers) {
            const openSince = drawer.sessionStart ?? drawer.openedAt;
            if (!openSince) continue; // the query rules this out

            const hoursOpen = Math.floor((now.getTime() - openSince.getTime()) / (60 * 60 * 1000));

            // One reminder per drawer per day, on the store's calendar
            const tz = DailyReconciliationService.safeTimezone(drawer.store.timezone);
            const today = DailyReconciliationService.localDayWindow(tz, storeLocalTime(now, tz).date);

            const alert = await AlertDedupService.createOnce(
                {
                    tenantUuid: drawer.tenantUuid,
                    storeUuid: drawer.storeUuid,
                    alertType: "ORDER_ISSUE",
                    category: "OPERATIONAL",
                    level: "WARNING",
                    priority: "MEDIUM",
                    source: "AUTOMATED_CHECK",
                    groupKey: `DRAWER_OPEN_TOO_LONG:${drawer.uuid}`,
                    title: "Cash Drawer Open Too Long",
                    message: `${drawer.terminalId ? `Terminal ${drawer.terminalId}` : "A cash drawer"} has been open for ${hoursOpen} hours`,
                    context: {
                        subType: "DRAWER_OPEN_TOO_LONG",
                        drawerUuid: drawer.uuid,
                        terminalId: drawer.terminalId,
                        sessionStart: openSince,
                        hoursOpen,
                    },
                },
                Date.now() - today.start.getTime()
            );
            if (alert) alertsCreated++;
        }
    
        logWithContext("info", "[CashDrawerReminder] Completed", {
            openDrawers: openDrawers.length,
            alertsCreated,
        });
    
        return { openDrawers: openDrawers.length, alertsCreated };
    }
}
