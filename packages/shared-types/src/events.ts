import type { KitchenTicket, OrderStatus } from "./orders.ts";

// The dashboard socket (docs/plan/ARCHITECTURE.md §7). Left out on purpose,
// because the server declares them but never sends them: payment:success,
// fraud:alert, alert:new and dashboard:refresh.

export const SOCKET_PATH = "/socket.io/dashboard";

export const rooms = {
    user: (userUuid: string) => `user:${userUuid}`,
    store: (storeUuid: string) => `store:${storeUuid}`,
    tenant: (tenantUuid: string) => `tenant:${tenantUuid}`,
    superadmin: () => "superadmin",
} as const;

// `timestamp` is an ISO string. An optional tenantUuid or storeUuid is only
// there in the superadmin room.
type ServerEvents = {
    // Store room. Sent when the order is paid, not when it is placed
    "order:new": { order: KitchenTicket; timestamp: string };
    "order:status-changed": { orderUuid: string; orderNumber?: string; from: OrderStatus; to: OrderStatus; timestamp: string };
    // Names no order: only a hint to refetch
    "payment:failed": { tenantUuid?: string; storeUuid?: string; timestamp: string };
    // The room of the customer who placed it
    "order:update": { orderUuid: string; orderNumber: string; status: OrderStatus; timestamp: string };
    // Tenant room. order:created comes before payment
    "order:created": { tenantUuid?: string; storeUuid: string; timestamp: string };
    "order:completed": { storeUuid: string; timestamp: string };
    "subscription:created": { tenantUuid?: string; timestamp: string };
    "subscription:cancelled": { tenantUuid?: string; timestamp: string };
    "quota:warning": { quotaKey: string; usagePercent: number; timestamp: string };
    "quota:exceeded": { quotaKey: string; timestamp: string };
    // To the socket that asked
    "subscribe:denied": { room: string };
};

export type ServerEventName = keyof ServerEvents;
export type ServerEventPayload<E extends ServerEventName> = ServerEvents[E];

// DENIED is final until access changes; ERROR is worth retrying
export type SubscribeResult = { ok: true } | { ok: false; code: "DENIED" | "ERROR" };

// Both maps in the form Socket.IO's client takes
export type ServerToClientEvents = { [E in ServerEventName]: (payload: ServerEvents[E]) => void };
export type ClientToServerEvents = {
    subscribe: (room: string, ack?: (result: SubscribeResult) => void) => void;
    unsubscribe: (room: string) => void;
};
