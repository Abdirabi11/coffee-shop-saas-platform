import type { z } from "zod";
import { platform } from "../endpoints/index.ts";
import type { ApiClient } from "../http/client.ts";
import type { PlanLimit } from "../schemas/billing.ts";
import { platformKeys, publicKeys } from "./keys.ts";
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

export const PLATFORM_PAGE = 25;
type Search = { search?: string; offset: number };
export const usePlatformTenants = (query: Search & { status?: "ACTIVE" | "SUSPENDED" }) =>
    useMyQuery(platformKeys.part("tenants", "list", query), (api, signal) => api.request(platform.tenants, { query: { ...query, limit: PLATFORM_PAGE }, signal }), minutely);
export const usePlatformTenant = (tenantUuid: string) =>
    useMyQuery(platformKeys.part("tenants", tenantUuid), (api, signal) => api.request(platform.tenant, { params: { tenantUuid }, signal }), minutely);
export const usePlatformUsers = (query: Search & { banned?: boolean }) =>
    useMyQuery(platformKeys.part("users", query), (api, signal) => api.request(platform.users, { query: { ...query, limit: PLATFORM_PAGE }, signal }), minutely);

// These change the counts of the overview as well
export const useSuspendTenant = (tenantUuid: string) =>
    useMyMutation((api, body: z.input<typeof platform.suspendTenant.body>) => api.request(platform.suspendTenant, { params: { tenantUuid }, body }), platformKeys.all);
export const useReactivateTenant = (tenantUuid: string) =>
    useMyMutation<void, void>((api) => api.request(platform.reactivateTenant, { params: { tenantUuid } }), platformKeys.all);
export const useBanUser = (userUuid: string) =>
    useMyMutation((api, body: z.input<typeof platform.banUser.body>) => api.request(platform.banUser, { params: { userUuid }, body }), platformKeys.all);
export const useUnbanUser = (userUuid: string) =>
    useMyMutation<void, void>((api) => api.request(platform.unbanUser, { params: { userUuid } }), platformKeys.all);

export const usePlatformPlans = () =>
    useMyQuery(platformKeys.part("plans"), (api, signal) => api.request(platform.plans, { signal }), minutely);
// What is offered at sign-up changes with it
const usePlanMutation = <V, T>(run: (api: ApiClient, variables: V) => Promise<T>) => useMyMutation(run, platformKeys.all, publicKeys.plans);
export const useCreatePlan = () =>
    usePlanMutation((api, body: z.input<typeof platform.createPlan.body>) => api.request(platform.createPlan, { body }));
export const useSetPlanVisibility = (planUuid: string) =>
    usePlanMutation((api, isPublic: boolean) => api.request(platform.setPlanVisibility, { params: { planUuid }, body: { isPublic } }));
export const useSetPlanActive = (planUuid: string) =>
    usePlanMutation((api, isActive: boolean) => api.request(isActive ? platform.enablePlan : platform.disablePlan, { params: { planUuid } }));
export const useAddPlanPrice = (planUuid: string) =>
    usePlanMutation((api, body: z.input<typeof platform.addPlanPrice.body>) => api.request(platform.addPlanPrice, { params: { planUuid }, body }));
// `exists`: the plan has this quota already, whatever it is set to
export const useSetPlanLimit = (planUuid: string) =>
    usePlanMutation((api, { key, name, limit, exists }: { key: PlanLimit; name: string; limit: number; exists: boolean }) => exists
        ? api.request(platform.setPlanQuota, { params: { planUuid, quotaKey: key }, body: { limit } })
        : api.request(platform.addPlanQuota, { params: { planUuid }, body: { quotaKey: key, quotaName: name, limit } }));
export const useCreatePlanVersion = (planUuid: string) =>
    usePlanMutation((api, body: z.input<typeof platform.createPlanVersion.body>) => api.request(platform.createPlanVersion, { params: { planUuid }, body }));

export type WebhookStatus = NonNullable<NonNullable<z.input<typeof platform.failedWebhooks.query>>["status"]>;
export const useFailedWebhooks = ({ offset, status }: { offset: number; status?: WebhookStatus }) =>
    useMyQuery(platformKeys.part("webhooks", offset, status), (api, signal) => api.request(platform.failedWebhooks, { query: { page: Math.floor(offset / PLATFORM_PAGE) + 1, limit: PLATFORM_PAGE, status }, signal }), minutely);
export const useRetryWebhook = (dlqUuid: string) =>
    useMyMutation<void, void>((api) => api.request(platform.retryWebhook, { params: { dlqUuid } }), platformKeys.all);
export const useAbandonWebhook = (dlqUuid: string) =>
    useMyMutation((api, body: z.input<typeof platform.abandonWebhook.body>) => api.request(platform.abandonWebhook, { params: { dlqUuid }, body }), platformKeys.all);

// Another admin can turn it on or off
export const useMaintenance = () =>
    useMyQuery(platformKeys.maintenance, (api, signal) => api.request(platform.maintenance, { signal }), { refetchInterval: 30_000 });
export const useSetMaintenance = () =>
    useMyMutation((api, body: z.input<typeof platform.setMaintenance.body>) => api.request(platform.setMaintenance, { body }), platformKeys.maintenance);
