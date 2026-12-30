import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts";

// What staff screens (KDS, store dashboard) get for an order over the store
// room: what to make and for whom. Every assigned staff member of the store
// can be in that room, so it carries no phone number, delivery address,
// payment details or prices.
export interface KitchenTicket {
    uuid: string;
    orderNumber: string;
    orderType: string;
    status: string;
    tableNumber: string | null;
    customerName: string | null;
    customerNotes: string | null;
    createdAt: Date;
    paidAt: Date | null;
    statusChangedAt: Date | null; // When it entered its current status
    source: "ONLINE" | "OFFLINE_SYNC";
    items: Array<{
        uuid: string;
        productName: string;
        quantity: number;
        specialInstructions: string | null;
        modifiers: Array<{ groupName: string; optionName: string }>;
    }>;
}

// The statuses a kitchen screen shows
export const KITCHEN_STATUSES = ["PAID", "PREPARING", "READY"] as const;
export type KitchenStatus = (typeof KITCHEN_STATUSES)[number];

const MAX_TICKETS = 200;

// One select and one mapper for REST and the socket, so they can't differ
const ticketSelect = {
    uuid: true,
    orderNumber: true,
    orderType: true,
    status: true,
    tableNumber: true,
    customerName: true,
    customerNotes: true,
    createdAt: true,
    syncSource: true,
    statusHistory: {
        orderBy: { createdAt: "desc" },
        select: { toStatus: true, createdAt: true },
    },
    // When it was paid, for paidAt below; never the payment itself
    payments: { select: { paidAt: true, processedAt: true } },
    items: {
        orderBy: { createdAt: "asc" },
        select: {
            uuid: true,
            productName: true,
            quantity: true,
            specialInstructions: true,
            selectedOptions: true,
        },
    },
} satisfies Prisma.OrderSelect;

function toTicket(order: Prisma.OrderGetPayload<{ select: typeof ticketSelect }>): KitchenTicket {
    const { syncSource, statusHistory, payments, items, ...fields } = order;

    // Cashier payments set PAID without a history row: use the payment's time
    const paidAt = statusHistory.find((h) => h.toStatus === "PAID")?.createdAt
        ?? payments.map((p) => p.paidAt ?? p.processedAt).find((at) => at !== null)
        ?? null;
    const statusChangedAt = statusHistory.find((h) => h.toStatus === order.status)?.createdAt
        ?? (order.status === "PAID" ? paidAt : null);

    return {
        ...fields,
        orderType: String(order.orderType),
        status: String(order.status),
        paidAt,
        statusChangedAt,
        source: syncSource === "CLIENT" ? "OFFLINE_SYNC" : "ONLINE",
        items: items.map(({ selectedOptions, ...item }) => ({
            ...item,
            // Stored with each option's cost; the kitchen only needs the names
            modifiers: Array.isArray(selectedOptions)
                ? selectedOptions.map((o: any) => ({ groupName: String(o?.groupName ?? ""), optionName: String(o?.optionName ?? "") }))
                : [],
        })),
    };
}

export class KitchenTicketService {

    static async forOrder(tenantUuid: string, orderUuid: string): Promise<KitchenTicket | null> {
        const order = await prisma.order.findFirst({
            where: { uuid: orderUuid, tenantUuid },
            select: ticketSelect,
        });
        return order && toTicket(order);
    }

    // The store's open tickets, oldest first
    static async forStore(input: {
        tenantUuid: string;
        storeUuid: string;
        statuses: readonly KitchenStatus[];
    }): Promise<KitchenTicket[]> {
        const orders = await prisma.order.findMany({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                status: { in: [...input.statuses] },
            },
            orderBy: [{ createdAt: "asc" }, { uuid: "asc" }],
            take: MAX_TICKETS,
            select: ticketSelect,
        });
        return orders.map(toTicket);
    }

    // Order number and the customer's user, for status broadcasts
    static async summary(orderUuid: string) {
        const order = await prisma.order.findUnique({
            where: { uuid: orderUuid },
            select: { orderNumber: true, tenantUser: { select: { userUuid: true } } },
        });
        if (!order) return null;
        return { orderNumber: order.orderNumber, customerUserUuid: order.tenantUser?.userUuid ?? null };
    }
}
