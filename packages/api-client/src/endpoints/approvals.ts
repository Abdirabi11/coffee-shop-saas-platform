import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import { zDone, zMinor } from "../schemas/common.ts";
import * as s from "../schemas/approvals.ts";

export const approvals = {
    hours: defineEndpoint({ method: "GET", path: "/api/staff/time-entry/pending/:storeUuid", scope: "tenant", query: z.object({ limit: z.int().min(1).max(200) }), response: s.pendingHours }),
    approveHours: defineEndpoint({ method: "POST", path: "/api/staff/time-entry/:timeEntryUuid/approve", scope: "tenant", response: zDone }),
    requests: defineEndpoint({ method: "GET", path: "/api/staff/approvals/pending/:storeUuid", scope: "tenant", response: s.approvalRequests }),
    approve: defineEndpoint({ method: "POST", path: "/api/staff/approvals/:requestUuid/approve", scope: "tenant", response: zDone }),
    reject: defineEndpoint({ method: "POST", path: "/api/staff/approvals/:requestUuid/reject", scope: "tenant", response: zDone }),
    // actualCash for a drawer that was closed uncounted, and only then. Also
    // settles its request.
    signOffDrawer: defineEndpoint({ method: "POST", path: "/api/staff/cash-drawer/:drawerUuid/approve-variance", scope: "tenant", body: z.object({ actualCash: zMinor.min(0).optional() }), response: zDone }),
};
