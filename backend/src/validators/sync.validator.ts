import { OrderType } from "@prisma/client";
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
