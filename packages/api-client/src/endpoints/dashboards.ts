import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import * as s from "../schemas/dashboard.ts";

const range = z.object({ dateFrom: z.iso.datetime(), dateTo: z.iso.datetime() });

export const storeDashboard = {
    today: defineEndpoint({ method: "GET", path: "/api/dashboards/store/:storeUuid/overview", scope: "tenant", response: s.storeToday }),
    byHour: defineEndpoint({ method: "GET", path: "/api/dashboards/store/:storeUuid/peak-hours", scope: "tenant", query: range, response: s.ordersByHour }),
    products: defineEndpoint({ method: "GET", path: "/api/dashboards/store/:storeUuid/products", scope: "tenant", query: range, response: s.topProducts }),
    stats: defineEndpoint({ method: "GET", path: "/api/order/stats", scope: "tenant", query: z.object({ storeUuid: z.string(), startDate: z.iso.datetime(), endDate: z.iso.datetime() }), response: s.orderStats }),
    clockedIn: defineEndpoint({ method: "GET", path: "/api/staff/time-entry/active/:storeUuid", scope: "tenant", response: s.staffClockedIn }),
};

// Owners and tenant admins
export const tenantDashboard = {
    // Without a range: today so far, each store's own day
    overview: defineEndpoint({ method: "GET", path: "/api/dashboards/tenant/overview", scope: "tenant", response: s.tenantOverview }),
    trend: defineEndpoint({ method: "GET", path: "/api/dashboards/tenant/revenue", scope: "tenant", query: range, response: s.revenueTrend }),
    stores: defineEndpoint({ method: "GET", path: "/api/dashboards/tenant/stores", scope: "tenant", query: range, response: s.storeComparison }),
};
