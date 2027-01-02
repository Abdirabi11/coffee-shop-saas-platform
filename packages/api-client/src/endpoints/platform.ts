import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import { zDone } from "../schemas/common.ts";
import * as s from "../schemas/platform.ts";

const period = z.object({ dateFrom: z.iso.datetime(), dateTo: z.iso.datetime() });
const page = { search: z.string().optional(), limit: z.int(), offset: z.int() };
const DASHBOARD = "/api/admin/dashboard", PLATFORM = "/api/admin/platform";

// Super admins. None of it belongs to a business, so none is named.
export const platform = {
    overview: defineEndpoint({ method: "GET", path: `${DASHBOARD}/overview`, scope: "user", query: period, response: s.platformOverview }),
    health: defineEndpoint({ method: "GET", path: `${DASHBOARD}/health`, scope: "user", response: s.platformHealth }),
    revenue: defineEndpoint({ method: "GET", path: `${DASHBOARD}/revenue`, scope: "user", query: period, response: s.platformRevenue }),
    growth: defineEndpoint({ method: "GET", path: `${DASHBOARD}/growth`, scope: "user", query: period, response: s.platformGrowth }),
    risk: defineEndpoint({ method: "GET", path: `${DASHBOARD}/risk`, scope: "user", response: s.platformRisk }),
    tenantHealth: defineEndpoint({ method: "GET", path: `${DASHBOARD}/tenant-health`, scope: "user", response: s.platformTenantHealth }),
    alerts: defineEndpoint({ method: "GET", path: `${DASHBOARD}/alerts`, scope: "user", query: z.object({ limit: z.int() }), response: s.platformAlerts }),
    webhookStatistics: defineEndpoint({ method: "GET", path: "/api/admin/webhooks/statistics", scope: "user", response: s.webhookStatistics }),
    tenants: defineEndpoint({ method: "GET", path: `${PLATFORM}/tenants`, scope: "user", query: z.object({ ...page, status: z.enum(["ACTIVE", "SUSPENDED"]).optional() }), response: s.platformTenants }),
    tenant: defineEndpoint({ method: "GET", path: `${PLATFORM}/tenants/:tenantUuid`, scope: "user", response: s.platformTenant }),
    suspendTenant: defineEndpoint({ method: "POST", path: `${PLATFORM}/tenants/:tenantUuid/suspend`, scope: "user", body: s.reasonBody, response: zDone }),
    reactivateTenant: defineEndpoint({ method: "POST", path: `${PLATFORM}/tenants/:tenantUuid/reactivate`, scope: "user", response: zDone }),
    users: defineEndpoint({ method: "GET", path: `${PLATFORM}/users`, scope: "user", query: z.object({ ...page, banned: z.boolean().optional() }), response: s.platformUsers }),
    banUser: defineEndpoint({ method: "POST", path: `${PLATFORM}/users/:userUuid/ban`, scope: "user", body: s.reasonBody, response: zDone }),
    unbanUser: defineEndpoint({ method: "POST", path: `${PLATFORM}/users/:userUuid/unban`, scope: "user", response: zDone }),
    maintenance: defineEndpoint({ method: "GET", path: `${PLATFORM}/maintenance`, scope: "user", response: s.maintenance }),
    setMaintenance: defineEndpoint({ method: "PUT", path: `${PLATFORM}/maintenance`, scope: "user", body: s.setMaintenanceBody, response: s.maintenance }),
};
