import type { z } from "zod";
import { platform } from "../endpoints/index.ts";
import { platformKeys } from "./keys.ts";
import { useMyMutation, useMyQuery } from "./provider.ts";

// For super admins: everything here answers 403 to anyone else
const minutely = { refetchInterval: 60_000 };
type Period = { dateFrom: string; dateTo: string };

export const usePlatformOverview = (period: Period) =>
    useMyQuery(platformKeys.part("overview", period), (api, signal) => api.request(platform.overview, { query: period, signal }), minutely);
export const usePlatformRevenue = (period: Period) =>
    useMyQuery(platformKeys.part("revenue", period), (api, signal) => api.request(platform.revenue, { query: period, signal }), minutely);
export const usePlatformGrowth = (period: Period) =>
    useMyQuery(platformKeys.part("growth", period), (api, signal) => api.request(platform.growth, { query: period, signal }), minutely);
export const usePlatformHealth = () =>
    useMyQuery(platformKeys.part("health"), (api, signal) => api.request(platform.health, { signal }), minutely);
export const usePlatformRisk = () =>
    useMyQuery(platformKeys.part("risk"), (api, signal) => api.request(platform.risk, { signal }), minutely);
export const usePlatformTenantHealth = () =>
    useMyQuery(platformKeys.part("tenant-health"), (api, signal) => api.request(platform.tenantHealth, { signal }), minutely);
export const usePlatformAlerts = (limit: number) =>
    useMyQuery(platformKeys.part("alerts", limit), (api, signal) => api.request(platform.alerts, { query: { limit }, signal }), minutely);
export const useWebhookStatistics = () =>
    useMyQuery(platformKeys.part("webhook-statistics"), (api, signal) => api.request(platform.webhookStatistics, { signal }), minutely);

// Another admin can turn it on or off
export const useMaintenance = () =>
    useMyQuery(platformKeys.maintenance, (api, signal) => api.request(platform.maintenance, { signal }), { refetchInterval: 30_000 });
export const useSetMaintenance = () =>
    useMyMutation((api, body: z.input<typeof platform.setMaintenance.body>) => api.request(platform.setMaintenance, { body }), platformKeys.maintenance);
