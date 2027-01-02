import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import { zDate, zDone } from "../schemas/common.ts";
import * as s from "../schemas/closing.ts";

const days = z.int().min(1).max(366);

// Managers
export const closing = {
    drawerSessions: defineEndpoint({ method: "GET", path: "/api/financial/drawer-reports/stores/:storeUuid/sessions", scope: "tenant", query: z.object({ days, limit: z.int() }), response: s.drawerSessions }),
    shiftReport: defineEndpoint({ method: "GET", path: "/api/financial/drawer-reports/:drawerUuid/shift", scope: "tenant", response: s.shiftReport }),
    day: defineEndpoint({ method: "GET", path: "/api/financial/reconciliation/stores/:storeUuid/daily", scope: "tenant", query: z.object({ date: zDate }), response: s.closedDay }),
    days: defineEndpoint({ method: "GET", path: "/api/financial/reconciliation/stores/:storeUuid/history", scope: "tenant", query: z.object({ days }), response: s.closedDays }),
    resolveDay: defineEndpoint({ method: "POST", path: "/api/financial/reconciliation/:reconciliationUuid/resolve", scope: "tenant", body: s.resolveDayBody, response: zDone }),
};
