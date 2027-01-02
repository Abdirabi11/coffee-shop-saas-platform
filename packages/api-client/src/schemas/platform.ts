import { z } from "zod";
import { inside, zMinor } from "./common.ts";

// For super admins. Two kinds of money meet here: what customers paid the
// businesses for orders, and what businesses pay the platform for their plan.

export const platformOverview = inside("data", z.object({
    tenants: z.object({ total: z.int(), active: z.int(), suspended: z.int() }),
    subscriptions: z.object({ active: z.int(), trialing: z.int(), cancelled: z.int() }),
    // Order money. Payments with status COMPLETED only: paid at a till and not
    // refunded since. Online ones stay PAID, so they aren't in it.
    revenue: z.object({ total: zMinor, period: zMinor }),
    orders: z.object({ total: z.int(), period: z.int() }), // completed ones
    stores: z.object({ total: z.int(), active: z.int() }),
    users: z.object({ total: z.int() }),
}));

export const platformHealth = inside("data", z.object({
    activity: z.object({ orders24h: z.int(), payments24h: z.int(), signups24h: z.int() }),
    issues: z.object({ failedPayments24h: z.int() }),
}));

export const platformRevenue = inside("data", z.object({
    byMethod: z.array(z.object({ method: z.string().nullable(), revenue: zMinor, count: z.int() })), // order money, as above
    invoices: z.object({ revenue: zMinor, count: z.int() }), // plan money: invoices marked as paid
}));

export const platformGrowth = inside("data", z.object({ tenants: z.object({ current: z.int() }) }));
export const platformRisk = inside("data", z.object({ payments: z.object({ failed7d: z.int() }) }));
export const platformTenantHealth = inside("data", z.object({ pastDue: z.int() }));
export const platformAlerts = inside("data", z.object({
    alerts: z.array(z.object({ uuid: z.string(), level: z.string(), title: z.string(), message: z.string(), createdAt: z.string() })),
}));
export const webhookStatistics = inside("statistics", z.object({ dlqCount: z.int() }));

export const maintenance = inside("data", z.object({ enabled: z.boolean(), message: z.string().nullable() }));
export const setMaintenanceBody = z.object({
    enabled: z.boolean(),
    message: z.string().trim().max(500).nullish(), // null: the server's own words
    reason: z.string().trim().max(500).optional(), // kept in the history, never shown
});
