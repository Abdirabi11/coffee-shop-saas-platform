// Enums here match backend/prisma/schema.prisma: scripts/check-prisma-enums.ts

export const OrderStatus = {
    PENDING: "PENDING",
    PAID: "PAID",
    PREPARING: "PREPARING",
    READY: "READY",
    COMPLETED: "COMPLETED",
    PAYMENT_FAILED: "PAYMENT_FAILED",
    CANCELLED: "CANCELLED",
} as const;
export type OrderStatus = (typeof OrderStatus)[keyof typeof OrderStatus];

export const OrderType = {
    DINE_IN: "DINE_IN",
    TAKEAWAY: "TAKEAWAY",
    DELIVERY: "DELIVERY",
    CURBSIDE: "CURBSIDE",
} as const;
export type OrderType = (typeof OrderType)[keyof typeof OrderType];

// What the server allows, copied from OrderStatus.service.ts. For showing the
// right buttons: the server checks every change again.
export const ORDER_TRANSITIONS: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
    PENDING: ["PAID", "PAYMENT_FAILED", "CANCELLED"],
    PAID: ["PREPARING", "CANCELLED"],
    PREPARING: ["READY", "CANCELLED"],
    READY: ["COMPLETED"],
    PAYMENT_FAILED: ["PAID", "CANCELLED"],
    CANCELLED: [],
    COMPLETED: [],
};

// Those staff may ask for by hand. The others belong to the payment flow.
// An order that is paid is cancelled through its cancel endpoint, which also
// requests the refund.
export const STAFF_SETTABLE_STATUSES: readonly OrderStatus[] = ["PREPARING", "READY", "COMPLETED", "CANCELLED"];

// What a kitchen screen gets, over HTTP and in order:new. No prices, phone
// numbers or addresses. Times are ISO strings.
export type KitchenTicket = {
    uuid: string;
    orderNumber: string;
    orderType: OrderType;
    status: OrderStatus;
    tableNumber: string | null;
    customerName: string | null;
    customerNotes: string | null;
    createdAt: string;
    paidAt: string | null;
    statusChangedAt: string | null; // when it entered its current status
    source: "ONLINE" | "OFFLINE_SYNC";
    items: Array<{
        uuid: string;
        productName: string;
        quantity: number;
        specialInstructions: string | null;
        modifiers: Array<{ groupName: string; optionName: string }>;
    }>;
};
