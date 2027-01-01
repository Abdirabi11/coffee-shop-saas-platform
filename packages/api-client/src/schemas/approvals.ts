import { z } from "zod";
import { inside, zMinor } from "./common.ts";

const name = z.object({ firstName: z.string(), lastName: z.string() });

// Hours that wait for approval, oldest first; total also counts what didn't fit
export const pendingHours = z.object({
    total: z.int(),
    entries: z.array(z.object({
        uuid: z.string(),
        userUuid: z.string(),
        user: name,
        clockInAt: z.string(),
        clockOutAt: z.string().nullable(), // null: still clocked in
        hoursWorked: z.number().nullable(),
        approvalReason: z.string().nullable(),
        conflictReason: z.string().nullable(),
        syncedAt: z.string().nullable(), // when the device sent the clock-in
        breakEntries: z.array(z.object({ uuid: z.string(), breakStart: z.string(), breakEnd: z.string().nullable(), breakType: z.string() })),
        shift: z.object({ scheduledStart: z.string(), scheduledEnd: z.string() }).nullable(),
    })),
});
export type PendingHours = z.output<typeof pendingHours>["entries"][number];

// requestData depends on approvalType. Coordinates in it go no further.
export const approvalRequests = inside("requests", z.array(z.object({
    uuid: z.string(),
    approvalType: z.string(),
    requestedBy: z.string(),
    requester: name,
    createdAt: z.string(),
    requestData: z.object({
        timeEntryUuid: z.string().nullish(),
        offlineTimestamp: z.string().nullish(),
        drawerUuid: z.string().nullish(),
        expectedCash: zMinor.nullish(),
        actualCash: zMinor.nullish(), // none: the drawer wasn't counted
        variance: zMinor.nullish(),
        permissionSlug: z.string().nullish(),
        validUntilMinutes: z.number().nullish(),
        reason: z.string().nullish(),
    }),
})));
export type ApprovalRequest = z.output<typeof approvalRequests>[number];
