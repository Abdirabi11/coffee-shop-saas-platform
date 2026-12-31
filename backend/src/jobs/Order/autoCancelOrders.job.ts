import prisma from "../../config/prisma.ts"
import { DeadLetterQueue } from "../../services/order/DeadLetterQueue.service.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { OrderCancellationService } from "../../services/order/OrderCancellation.service.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";

const AUTO_CANCEL_MINUTES = 15;
const OFFLINE_UNPAID_ALERT_MINUTES = 60;

export class AutoCancelOrdersJob{
    static async run(){
        const startTime = Date.now();
        const cutoff = new Date(Date.now() - AUTO_CANCEL_MINUTES * 60 * 1000);

        logWithContext("info", "[AutoCancelOrders] Starting job", {
            cutoffTime: cutoff.toISOString(),
        });

        try {
            const orders = await prisma.order.findMany({
                where: {
                    status: { in: ["PENDING"] },
                    paymentStatus: "PENDING",
                    createdAt: { lt: cutoff },
                    // An offline sale: the customer paid and left (see
                    // alertUnpaidOfflineSales)
                    syncSource: { not: "CLIENT" },
                },
                select: {
                    uuid: true,
                    tenantUuid: true,
                    storeUuid: true,
                    orderNumber: true,
                    status: true,
                },
                take: 100, // Process in batches
            });
        
            logWithContext("info", "[AutoCancelOrders] Found orders to cancel", {
                count: orders.length,
            });

            let cancelled = 0;
            let failed = 0;

            for (const order of orders) {
                try {
                   // Use proper cancellation service
                    await OrderCancellationService.cancelBeforePayment({
                        tenantUuid: order.tenantUuid,
                        orderUuid: order.uuid,
                        reason: `Auto-cancelled: No payment received within ${AUTO_CANCEL_MINUTES} minutes`,
                        cancelledBy: "SYSTEM",
                    });

                    cancelled++;

                    logWithContext("info", "[AutoCancelOrders] Order cancelled", {
                        orderUuid: order.uuid,
                        orderNumber: order.orderNumber,
                    });
                } catch (err: any) {
                    failed++;

                    logWithContext("error", "[AutoCancelOrders] Failed to cancel order", {
                        orderUuid: order.uuid,
                        error: err.message,
                    });
            
                    await DeadLetterQueue.record(
                        order.tenantUuid,
                        "AUTO_CANCEL_ORDER",
                        {
                            orderUuid: order.uuid,
                            orderNumber: order.orderNumber,
                            storeUuid: order.storeUuid,
                            currentStatus: order.status,
                        },
                        err.message
                    );
                }
            };
            const alerted = await this.alertUnpaidOfflineSales();
            const duration = Date.now() - startTime;

            logWithContext("info", "[AutoCancelOrders] Job completed", {
                cancelled,
                failed,
                alerted,
                durationMs: duration,
            });
      
            MetricsService.increment("order.auto_cancelled", cancelled);
            MetricsService.timing("order.auto_cancel.duration", duration);
      
            return { cancelled, failed };
        } catch (error: any) {
            logWithContext("error", "[AutoCancelOrders] Job failed", {
                error: error.message,
            });
        
            MetricsService.increment("order.auto_cancel.error", 1);
            throw error; 
        }
    }

    // An offline sale whose payment never followed has cash in a drawer with
    // no payment behind it. Raised once per order, for a person to look into.
    private static async alertUnpaidOfflineSales(): Promise<number> {
        const orders = await prisma.order.findMany({
            where: {
                syncSource: "CLIENT",
                status: "PENDING",
                paymentStatus: "PENDING",
                createdAt: { lt: new Date(Date.now() - OFFLINE_UNPAID_ALERT_MINUTES * 60 * 1000) },
            },
            select: { uuid: true, tenantUuid: true, storeUuid: true, orderNumber: true, totalAmount: true },
        });
        if (orders.length === 0) return 0;

        const keyOf = (orderUuid: string) => `OFFLINE_ORDER_UNPAID:${orderUuid}`;
        const raised = await prisma.adminAlert.findMany({
            where: {
                tenantUuid: { in: [...new Set(orders.map((o) => o.tenantUuid))] },
                groupKey: { in: orders.map((o) => keyOf(o.uuid)) },
            },
            select: { groupKey: true },
        });
        const known = new Set(raised.map((a) => a.groupKey));

        const { count } = await prisma.adminAlert.createMany({
            data: orders.filter((o) => !known.has(keyOf(o.uuid))).map((o) => ({
                tenantUuid: o.tenantUuid,
                storeUuid: o.storeUuid,
                alertType: "ORDER_ISSUE" as const,
                category: "FINANCIAL" as const,
                level: "WARNING" as const,
                title: "Offline sale without a payment",
                message: `Order ${o.orderNumber} was sold offline over ${OFFLINE_UNPAID_ALERT_MINUTES} minutes ago and its payment never arrived`,
                actionRequired: "Check that the till is online and has finished syncing",
                affectedEntity: "ORDER",
                affectedEntityId: o.uuid,
                groupKey: keyOf(o.uuid),
                context: { orderNumber: o.orderNumber, totalAmount: o.totalAmount },
            })),
        });
        return count;
    }
};