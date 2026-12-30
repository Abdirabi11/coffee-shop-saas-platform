import dayjs from "dayjs";
import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";

const OUTBOX_BACKLOG_LIMIT = 1000;
const DLQ_LIMIT = 100;

export class WebhookMonitoringJob {
  
    //Monitor webhook health and create alerts
    static async run() {
        const startTime = Date.now();

        logWithContext("info", "[WebhookMonitoring] Starting monitoring job");

        try {
            const last24h = dayjs().subtract(24, "hour").toDate();

            // Check for webhooks with high failure rates
            await this.checkFailureRates(last24h);

            // Check for stuck deliveries
            await this.checkStuckDeliveries();

            // Check DLQ size
            await this.checkDLQSize();

            // Check outbox backlog
            await this.checkOutboxBacklog();

            const duration = Date.now() - startTime;

            logWithContext("info", "[WebhookMonitoring] Monitoring completed", {
                durationMs: duration,
            });

            MetricsService.timing("webhook.monitoring.job.duration", duration);

        } catch (error: any) {
            logWithContext("error", "[WebhookMonitoring] Job failed", {
                error: error.message,
            });

            MetricsService.increment("webhook.monitoring.job.error", 1);
            // Swallowing it recorded every failed run as a success
            throw error;
        }
    }

    //Check for webhooks with high failure rates
    private static async checkFailureRates(since: Date) {
        const webhooks = await prisma.webhook.findMany({
            where: { isActive: true },
            include: {
                deliveries: {
                    where: { createdAt: { gte: since } },
                    select: { status: true },
                },
            },
        });

        for (const webhook of webhooks) {
            const total = webhook.deliveries.length;
            if (total < 10) continue; // Skip if too few deliveries

            const failed = webhook.deliveries.filter(
                (d) => d.status === "FAILED"
            ).length;

            const failureRate = (failed / total) * 100;

            if (failureRate > 50) {
                await this.alertOnce({
                    tenantUuid: webhook.tenantUuid,
                    storeUuid: webhook.storeUuid,
                    groupKey: `WEBHOOK_HIGH_FAILURE_RATE:${webhook.uuid}`,
                    priority: "MEDIUM",
                    title: "Webhook High Failure Rate",
                    message: `Webhook ${webhook.url} has ${failureRate.toFixed(1)}% failure rate in last 24h`,
                    context: {
                        subType: "WEBHOOK_HIGH_FAILURE_RATE",
                        webhookUuid: webhook.uuid,
                        url: webhook.url,
                        failureRate,
                        total,
                        failed,
                    },
                });

                logWithContext("warn", "[WebhookMonitoring] High failure rate detected", {
                    webhookUuid: webhook.uuid,
                    failureRate,
                });
            }
        }
    }

    private static async checkStuckDeliveries() {
        const oneHourAgo = dayjs().subtract(1, "hour").toDate();

        const stuckCount = await prisma.webhookDelivery.count({
            where: {
                status: "SENDING",
                createdAt: { lt: oneHourAgo },
            },
        });

        if (stuckCount > 0) {
            // Reset stuck deliveries
            await prisma.webhookDelivery.updateMany({
                where: {
                    status: "SENDING",
                    createdAt: { lt: oneHourAgo },
                },
                data: {
                    status: "PENDING",
                    nextRetryAt: new Date(),
                },
            });

            logWithContext("warn", "[WebhookMonitoring] Reset stuck deliveries", {
                count: stuckCount,
            });

            MetricsService.gauge("webhook.stuck_deliveries", stuckCount);
        };
    }

    private static async checkDLQSize() {
        const dlqCount = await prisma.webhookDeadLetter.count({
            where: { status: "FAILED" },
        });

        MetricsService.gauge("webhook.dlq.size", dlqCount);

        // Dead letters carry no tenant, and an AdminAlert needs a real one, so
        // this reaches the operators through the log and the gauge only
        if (dlqCount > DLQ_LIMIT) {
            logWithContext("error", "[WebhookMonitoring] Dead letter queue growing", { dlqCount });
        }
    }

    private static async checkOutboxBacklog() {
        const byTenant = await prisma.webhookOutbox.groupBy({
            by: ["tenantUuid"],
            where: { status: "PENDING" },
            _count: { _all: true },
        });
        const backlogCount = byTenant.reduce((sum, t) => sum + t._count._all, 0);

        MetricsService.gauge("webhook.outbox.backlog", backlogCount);

        if (backlogCount <= OUTBOX_BACKLOG_LIMIT) return;
        logWithContext("error", "[WebhookMonitoring] Outbox backlog", { backlogCount });

        // Each tenant hears about its own backlog, never the platform's total.
        // The outbox has no foreign key, so skip tenants that don't exist.
        const large = byTenant.filter((t) => t._count._all > OUTBOX_BACKLOG_LIMIT);
        const tenants = await prisma.tenant.findMany({
            where: { uuid: { in: large.map((t) => t.tenantUuid) } },
            select: { uuid: true },
        });
        for (const tenant of tenants) {
            const pending = large.find((t) => t.tenantUuid === tenant.uuid)?._count._all;
            await this.alertOnce({
                tenantUuid: tenant.uuid,
                groupKey: "WEBHOOK_OUTBOX_BACKLOG",
                priority: "HIGH",
                title: "Webhook Outbox Backlog",
                message: `Outbox has ${pending} pending items`,
                context: { subType: "WEBHOOK_OUTBOX_BACKLOG", backlogCount: pending },
            });
        }
    }

    // One open alert per condition, however long it lasts; it is raised again
    // only once someone has closed it. The job lock keeps runs from racing.
    private static async alertOnce(
        alert: Pick<Prisma.AdminAlertUncheckedCreateInput, "tenantUuid" | "storeUuid" | "priority" | "title" | "message" | "context"> & { groupKey: string }
    ) {
        const open = await prisma.adminAlert.findFirst({
            where: {
                tenantUuid: alert.tenantUuid,
                groupKey: alert.groupKey,
                status: { in: ["ACTIVE", "ACKNOWLEDGED", "IN_PROGRESS", "SNOOZED"] },
            },
            select: { uuid: true },
        });
        if (open) {
            await prisma.adminAlert.update({ where: { uuid: open.uuid }, data: { duplicateCount: { increment: 1 } } });
            return;
        }
        await prisma.adminAlert.create({
            data: {
                ...alert,
                alertType: "INTEGRATION_FAILED",
                category: "TECHNICAL",
                level: "WARNING",
                source: "MONITORING",
                status: "ACTIVE",
            },
        });
    }
}
