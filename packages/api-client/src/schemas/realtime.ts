import { OrderStatus, OrderType, type ServerEventName, type ServerEventPayload } from "@coffee-shop/shared-types";
import { z } from "zod";

// What a kitchen screen gets, over HTTP and in order:new
export const kitchenTicket = z.object({
    uuid: z.string(),
    orderNumber: z.string(),
    orderType: z.enum(OrderType),
    status: z.enum(OrderStatus),
    tableNumber: z.string().nullable(),
    customerName: z.string().nullable(),
    customerNotes: z.string().nullable(),
    createdAt: z.string(),
    paidAt: z.string().nullable(),
    statusChangedAt: z.string().nullable(),
    source: z.enum(["ONLINE", "OFFLINE_SYNC"]),
    items: z.array(z.object({
        uuid: z.string(),
        productName: z.string(),
        quantity: z.int(),
        specialInstructions: z.string().nullable(),
        modifiers: z.array(z.object({ groupName: z.string(), optionName: z.string() })),
    })),
});

// Strict, unlike answers over HTTP: an event that doesn't fit is replaced by a
// refetch, so nothing crashes
const timestamp = z.string();
const tenantUuid = z.string().optional();
export const serverEvents: { [E in ServerEventName]: z.ZodType<ServerEventPayload<E>> } = {
    "order:new": z.object({ order: kitchenTicket, timestamp }),
    "order:status-changed": z.object({ orderUuid: z.string(), orderNumber: z.string().optional(), from: z.enum(OrderStatus), to: z.enum(OrderStatus), timestamp }),
    "payment:failed": z.object({ tenantUuid, storeUuid: z.string().optional(), timestamp }),
    "order:update": z.object({ orderUuid: z.string(), orderNumber: z.string(), status: z.enum(OrderStatus), timestamp }),
    "order:created": z.object({ tenantUuid, storeUuid: z.string(), timestamp }),
    "order:completed": z.object({ storeUuid: z.string(), timestamp }),
    "subscription:created": z.object({ tenantUuid, timestamp }),
    "subscription:cancelled": z.object({ tenantUuid, timestamp }),
    "quota:warning": z.object({ quotaKey: z.string(), usagePercent: z.number(), timestamp }),
    "quota:exceeded": z.object({ quotaKey: z.string(), timestamp }),
    "subscribe:denied": z.object({ room: z.string() }),
};
