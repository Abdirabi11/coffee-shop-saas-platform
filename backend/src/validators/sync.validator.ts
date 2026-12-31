import { BreakType, CountType, OrderType, TaskStatus } from "@prisma/client";
import { z } from "zod";

// How far a device's clock is believed (docs/plan/ARCHITECTURE.md §6.6)
const MAX_AGE_MS = 72 * 60 * 60 * 1000;
const MAX_AHEAD_MS = 2 * 60 * 1000;

export function isWithinOfflineWindow(at: Date, now = new Date()): boolean {
    const age = now.getTime() - at.getTime();
    return age <= MAX_AGE_MS && age >= -MAX_AHEAD_MS;
}

// Minor units, within the database's integer
export const minorUnits = z.number().int().min(0).max(2_147_483_647);

const cashTaken = {
    cashierUserUuid: z.string().min(1).max(64),
    soldAt: z.iso.datetime({ offset: true }),
    collectedAmount: minorUnits,
    amountTendered: minorUnits,
    changeGiven: minorUnits,
};
const addsUp = (v: { amountTendered: number; changeGiven: number; collectedAmount: number }) =>
    v.amountTendered - v.changeGiven === v.collectedAmount;
const ADDS_UP = { message: "amountTendered - changeGiven must equal collectedAmount", path: ["collectedAmount"] };

// A cash sale finished while offline: the customer has paid and left
export const offlineSaleSchema = z.object({ ...cashTaken, handedOver: z.boolean() }).refine(addsUp, ADDS_UP);
export type OfflineSale = z.infer<typeof offlineSaleSchema>;

// The same cash, sent with its payment (POST /api/cashier/process)
export const offlineCaptureSchema = z.object(cashTaken).refine(addsUp, ADDS_UP);
export type OfflineCapture = z.infer<typeof offlineCaptureSchema>;

const syncItem = z.object({
    productUuid: z.string().min(1),
    quantity: z.number().int().positive(),
    specialInstructions: z.string().optional().catch(undefined),
    modifiers: z.array(z.object({
        optionUuid: z.string(),
        quantity: z.number().int().positive().catch(1),
    })).optional(),
});
export const syncItemsSchema = z.array(syncItem).min(1).max(100);

// One entry of POST /api/staff/offline/sync-orders. Optional text that isn't
// text is dropped, as it always was. `items` is checked when the order is
// created (syncItemsSchema): a replay or an UPDATE doesn't need any.
export const syncOrderEntrySchema = z.object({
    // Becomes the order's primary key
    clientOrderUuid: z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i),
    storeUuid: z.string().min(1),
    operation: z.enum(["CREATE", "UPDATE"]).catch("CREATE"),
    orderType: z.enum(OrderType).catch("DINE_IN"),
    items: z.unknown(),
    status: z.string().catch("PENDING"),
    createdAt: z.string().optional().catch(undefined),
    lastModifiedAt: z.string().optional().catch(undefined),
    totalAmount: z.number().optional().catch(undefined),
    tableNumber: z.string().optional().catch(undefined),
    customerNotes: z.string().optional().catch(undefined),
    offlineSale: offlineSaleSchema.optional(),
});
export type SyncOrderEntry = z.infer<typeof syncOrderEntrySchema>;

// One action of POST /api/staff/offline/sync. A device may send null for a
// field it has nothing for.
const optional = <T extends z.ZodType>(type: T) => type.nullish().transform((v) => v ?? undefined);
const id = optional(z.string().min(1).max(64));

export const offlineActionSchema = z.object({
    clientActionUuid: z.uuid(), // once per action; a retry sends the same one
    type: z.string().min(1).max(50),
    timestamp: z.iso.datetime({ offset: true }),
    deviceId: z.string().max(200).default("unknown"),
    // A colleague who did it at this till (POS token only)
    actorUserUuid: id,
    data: z.preprocess((sent) => sent ?? {}, z.object({
        latitude: optional(z.number()),
        longitude: optional(z.number()),
        shiftUuid: id,
        timeEntryUuid: id,
        breakEntryUuid: id,
        breakType: optional(z.enum(BreakType)),
        drawerUuid: id,
        countType: z.enum(CountType).optional().catch(undefined),
        denominations: z.record(z.string(), z.unknown()).optional().catch(undefined),
        announcementUuid: id,
        taskUuid: id,
        status: optional(z.enum(TaskStatus)),
        completionNotes: z.string().optional().catch(undefined),
    })),
});
export type OfflineAction = z.infer<typeof offlineActionSchema>;

export const offlineSyncSchema = z.object({
    storeUuid: z.string().min(1).max(64),
    actions: z.array(z.unknown()), // offlineActionSchema, one by one: a bad one doesn't stop the rest
});
