import type { z } from "zod";
import { closing } from "../endpoints/index.ts";
import { useTenantMutation, useTenantQuery } from "./provider.ts";

const options = { refetchInterval: 60_000 }; // nothing announces a closed drawer or day

// The latest ones opened in that time, no more than this
export const DRAWER_LIMIT = 200;
export const useDrawerSessions = (storeUuid: string, days: number) =>
    useTenantQuery((keys) => keys.closing(storeUuid, "drawers", days), (api, signal) => api.request(closing.drawerSessions, { params: { storeUuid }, query: { days, limit: DRAWER_LIMIT }, signal }), options);
export const useShiftReport = (storeUuid: string, drawerUuid: string) =>
    useTenantQuery((keys) => keys.closing(storeUuid, "shift", drawerUuid), (api, signal) => api.request(closing.shiftReport, { params: { drawerUuid }, signal }), options);
export const useClosedDay = (storeUuid: string, date: string) =>
    useTenantQuery((keys) => keys.closing(storeUuid, "day", date), (api, signal) => api.request(closing.day, { params: { storeUuid }, query: { date }, signal }), options);
export const useClosedDays = (storeUuid: string, days: number) =>
    useTenantQuery((keys) => keys.closing(storeUuid, "days", days), (api, signal) => api.request(closing.days, { params: { storeUuid }, query: { days }, signal }), options);
export const useResolveDay = (storeUuid: string, reconciliationUuid: string) =>
    useTenantMutation((api, body: z.input<typeof closing.resolveDay.body>) => api.request(closing.resolveDay, { params: { reconciliationUuid }, body }), (keys) => keys.closing(storeUuid));
