import { OrderStatus, OrderType, PaymentMethod, PaymentStatus, RefundStatus } from "@coffee-shop/shared-types";
import { z } from "zod";
import { inside, zDate, zMinor, zOpenEnum } from "./common.ts";

const reason = z.string().trim().min(5, "Use at least 5 characters").max(500);

// ── Requests ──

export const listOrdersQuery = z.object({
    storeUuid: z.string(),
    status: z.enum(OrderStatus).optional(),
    orderType: z.enum(OrderType).optional(),
    search: z.string().optional(), // order number, customer name or phone
    startDate: z.iso.datetime().optional(), // instants, both included
    endDate: z.iso.datetime().optional(),
    page: z.int().min(1).optional(),
    limit: z.int().min(1).max(100).optional(),
});
export const orderStatusBody = z.object({ status: z.enum(["PREPARING", "READY", "COMPLETED", "CANCELLED"]), reason: reason.optional() });
export const cancelOrderBody = z.object({ reason });

// amount left out: everything that is left
export const requestRefundBody = z.object({ orderUuid: z.string(), amount: zMinor.positive().optional(), reason });
export const rejectRefundBody = z.object({ reason });
export const listRefundsQuery = z.object({
    storeUuid: z.string(),
    status: z.enum(RefundStatus).optional(),
    orderUuid: z.string().optional(),
    from: zDate.optional(), // days at the store, both included
    to: zDate.optional(),
    cursor: z.string().optional(),
    limit: z.int().min(1).max(100).optional(),
});
export const payCashRefundBody = z.object({ drawerUuid: z.string() });
export const markCardRefundedBody = z.object({ terminalReference: z.string().max(100).optional() });

// ── Answers ──

const modifiers = z.array(z.object({ groupName: z.string().optional(), optionName: z.string() })).nullable();
const item = z.object({
    uuid: z.string(),
    productName: z.string(),
    quantity: z.int(),
    specialInstructions: z.string().nullable(),
    selectedOptions: modifiers,
});
const order = z.object({
    uuid: z.string(),
    storeUuid: z.string(),
    orderNumber: z.string(),
    orderType: zOpenEnum(OrderType),
    status: zOpenEnum(OrderStatus),
    tableNumber: z.string().nullable(),
    customerName: z.string().nullable(),
    createdAt: z.string(),
});

// As much of an order as order:new brings too, so the board holds one kind
export const boardOrders = inside("orders", z.array(order.omit({ storeUuid: true }).extend({ items: z.array(item) }).transform(({ items, ...rest }) => ({
    ...rest,
    items: items.map(({ selectedOptions, ...line }) => ({ ...line, modifiers: (selectedOptions ?? []).map(({ optionName }) => ({ optionName })) })),
}))));
export type BoardOrder = z.output<typeof boardOrders>[number];

const payment = z.object({
    uuid: z.string(),
    status: zOpenEnum(PaymentStatus),
    paymentMethod: zOpenEnum(PaymentMethod),
    provider: z.string().nullable(),
    amount: zMinor,
    currency: z.string(),
    amountTendered: zMinor.nullable(),
    changeGiven: zMinor.nullable(),
    processedAt: z.string().nullable(),
    paidAt: z.string().nullable(),
});

export const orderList = z.object({
    orders: z.array(order.extend({ totalAmount: zMinor, currency: z.string(), payments: z.array(payment) })),
    pagination: z.object({ page: z.int(), limit: z.int(), total: z.int(), totalPages: z.int() }),
});

export type OrderRow = z.output<typeof orderList>["orders"][number];

export const orderDetail = inside("order", order.extend({
    customerPhone: z.string().nullable(),
    customerNotes: z.string().nullable(),
    currency: z.string(),
    subtotal: zMinor,
    discountAmount: zMinor,
    taxAmount: zMinor,
    serviceCharge: zMinor,
    deliveryFee: zMinor,
    tipAmount: zMinor.nullable(),
    totalAmount: zMinor,
    cancellationReason: z.string().nullable(),
    items: z.array(item.extend({ unitPrice: zMinor, subtotal: zMinor })),
    payments: z.array(payment), // at most one
    refunds: z.array(z.object({ uuid: z.string(), status: zOpenEnum(RefundStatus), amount: zMinor, currency: z.string(), requestedAt: z.string() })),
    statusHistory: z.array(z.object({ uuid: z.string(), toStatus: zOpenEnum(OrderStatus), changedBy: z.string().nullable(), reason: z.string().nullable(), createdAt: z.string() })),
}));
export type OrderDetail = z.output<typeof orderDetail>;

export const cancelledOrder = z.object({ refundRequested: z.boolean() });

// Only managers can read it. Optional parts are left out, not null.
export const receipt = inside("data", z.object({
    receiptNumber: z.string(),
    orderNumber: z.string(),
    orderDate: z.string(),
    storeName: z.string(),
    storeAddress: z.string().optional(),
    paymentMethod: z.string(), // in words
    items: z.array(z.object({ name: z.string(), quantity: z.int(), unitPrice: zMinor, options: z.string().optional(), subtotal: zMinor })),
    subtotal: zMinor,
    tax: zMinor,
    discount: zMinor,
    total: zMinor,
    amountTendered: zMinor.optional(),
    changeGiven: zMinor.optional(),
    currency: z.string(),
}));

// What has to happen for the money to go back
export const RefundAction = {
    AWAITING_APPROVAL: "AWAITING_APPROVAL",
    PAY_CASH: "PAY_CASH",
    KEY_ON_TERMINAL: "KEY_ON_TERMINAL",
    AUTOMATIC: "AUTOMATIC",
} as const;

const refundView = z.object({
    uuid: z.string(),
    orderUuid: z.string(),
    orderNumber: z.string(),
    amount: zMinor,
    currency: z.string(),
    status: zOpenEnum(RefundStatus),
    reason: z.string(),
    requestedBy: z.string().nullable(),
    requestedAt: z.string(),
    processedAt: z.string().nullable(),
    failureReason: z.string().nullable(),
    rejection: z.object({ reason: z.string() }).nullable(),
    nextAction: zOpenEnum(RefundAction).nullable(),
});
export type Refund = z.output<typeof refundView>;
export const refund = inside("data", refundView);
export const refundList = z.object({ data: z.array(refundView), nextCursor: z.string().nullable() })
    .transform(({ data, nextCursor }) => ({ refunds: data, nextCursor }));

// The open ones, to pay a refund out of
export const openDrawers = inside("data", z.array(z.object({
    uuid: z.string(),
    status: z.string(),
    terminalId: z.string().nullable(),
    drawerNumber: z.string().nullable(),
    user: z.object({ firstName: z.string().nullable(), lastName: z.string().nullable() }).nullable(),
}))).transform((drawers) => drawers.filter(({ status }) => status === "OPEN"));
