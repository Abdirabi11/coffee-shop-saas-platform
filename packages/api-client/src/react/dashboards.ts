import { storeDashboard, tenantDashboard } from "../endpoints/index.ts";
import type { StoreDay } from "../time/storeTime.ts";
import { useTenantQuery } from "./provider.ts";

// No event says that money moved, and the server keeps its answers for about
// this long as well
const options = { refetchInterval: 60_000 };
type Range = Pick<StoreDay, "start" | "end">;
const asked = ({ start, end }: Range) => ({ dateFrom: start.toISOString(), dateTo: end.toISOString() });

export const useStoreToday = (storeUuid: string) =>
    useTenantQuery((keys) => keys.dashboard(storeUuid, "today"), (api, signal) => api.request(storeDashboard.today, { params: { storeUuid }, signal }), options);
export const useClockedIn = (storeUuid: string) =>
    useTenantQuery((keys) => keys.dashboard(storeUuid, "clocked-in"), (api, signal) => api.request(storeDashboard.clockedIn, { params: { storeUuid }, signal }), options);
// These two take the last instant as well, which belongs to the next day
const justBefore = (end: Date) => new Date(end.getTime() - 1);
export const useOrdersByHour = (storeUuid: string, { start, end }: Range) =>
    useTenantQuery((keys) => keys.dashboard(storeUuid, "by-hour", start), (api, signal) => api.request(storeDashboard.byHour, { params: { storeUuid }, query: asked({ start, end: justBefore(end) }), signal }), options);
export const useOrderStats = (storeUuid: string, { start, end }: Range) =>
    useTenantQuery((keys) => keys.dashboard(storeUuid, "stats", start), (api, signal) => api.request(storeDashboard.stats, { query: { storeUuid, startDate: start.toISOString(), endDate: justBefore(end).toISOString() }, signal }), options);
export const useTopProducts = (storeUuid: string, range: Range) =>
    useTenantQuery((keys) => keys.dashboard(storeUuid, "products", range.start), (api, signal) => api.request(storeDashboard.products, { params: { storeUuid }, query: asked(range), signal }), options);

export const useTenantOverview = () =>
    useTenantQuery((keys) => keys.tenantDashboard("overview"), (api, signal) => api.request(tenantDashboard.overview, { signal }), options);
export const useRevenueTrend = (range: Range) =>
    useTenantQuery((keys) => keys.tenantDashboard("trend", range), (api, signal) => api.request(tenantDashboard.trend, { query: asked(range), signal }), options);
export const useStoreComparison = (range: Range) =>
    useTenantQuery((keys) => keys.tenantDashboard("stores", range), (api, signal) => api.request(tenantDashboard.stores, { query: asked(range), signal }), options);
