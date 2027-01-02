import { z } from "zod";
import { inside, zDate, zMinor } from "./common.ts";

// Money that came in, less what was paid back, less the providers' fees: the
// daily reconciliation's rules, by when the money moved
const revenue = z.object({ gross: zMinor, refunds: zMinor, providerFees: zMinor, payments: z.int() });

export const storeToday = inside("data", z.object({
    date: zDate, // at the store
    timezone: z.string(),
    orders: z.object({ today: z.int(), completed: z.int() }),
    revenue: revenue.extend({ today: zMinor }), // the net
}));
// Only hours with orders are there. Cancelled orders count too.
export const ordersByHour = inside("data", z.array(z.object({ hour: z.int().min(0).max(23), orders: z.int() })));
export const topProducts = inside("data", z.array(z.object({
    product: z.object({ uuid: z.string(), name: z.string() }).optional(), // none: deleted
    quantitySold: z.int(),
    revenue: zMinor,
})));
export const orderStats = inside("stats", z.object({ completedOrders: z.int(), averageOrderValue: zMinor })); // of completed orders
export const staffClockedIn = inside("entries", z.array(z.object({ uuid: z.string(), clockInAt: z.string(), user: z.object({ firstName: z.string(), lastName: z.string() }) })));

export const tenantOverview = inside("data", z.object({
    revenue: zMinor, // the net
    revenueDetail: revenue,
    completedOrders: z.int(),
    averageOrderValue: z.number().transform(Math.round), // cents, with decimals
    generatedAt: z.string(),
}));
// orderCount is how many payments came in, here and below
export const revenueTrend = inside("data", z.object({
    data: z.array(z.object({ period: zDate, revenue: zMinor, gross: zMinor, refunds: zMinor, providerFees: zMinor, orderCount: z.int() })),
    totals: z.object({ revenue: zMinor, orders: z.int() }),
}));
// The stores in business, best first
export const storeComparison = inside("data", z.array(z.object({ storeUuid: z.string(), storeName: z.string(), revenue: zMinor, orderCount: z.int(), staffOnShift: z.int() })));
export type StoreComparison = z.output<typeof storeComparison>[number];
