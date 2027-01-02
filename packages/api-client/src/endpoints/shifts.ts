import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import { zDate, zDone } from "../schemas/common.ts";
import * as s from "../schemas/shifts.ts";

const day = z.object({ date: zDate }); // a calendar day at the store

export const shifts = {
    onDay: defineEndpoint({ method: "GET", path: "/api/staff/shifts/store/:storeUuid", scope: "tenant", query: day, response: s.storeShifts }),
    coverage: defineEndpoint({ method: "GET", path: "/api/staff/shifts/coverage/:storeUuid", scope: "tenant", query: day, response: s.shiftCoverage }),
    create: defineEndpoint({ method: "POST", path: "/api/staff/shifts", scope: "tenant", body: s.createShiftBody, response: zDone }),
    update: defineEndpoint({ method: "PATCH", path: "/api/staff/shifts/:shiftUuid", scope: "tenant", body: s.updateShiftBody, response: zDone }),
    cancel: defineEndpoint({ method: "DELETE", path: "/api/staff/shifts/:shiftUuid", scope: "tenant", response: zDone }),
};
