// Answers about orders and refunds, in the server's own shape
import { account, hasSession, ME, member, ROTATE } from "@/test/open-app";

export const ACTIVE = "/api/order/active?storeUuid=s-North";
export const refundsAt = (query: string) => `/api/financial/refunds?storeUuid=s-North&${query}`;
export const HISTORY = "/api/staff/cash-drawer/history/s-North?limit=100";
export const at = (role: string) => ({ [ROTATE]: hasSession, [ME]: account([member("Bean", { stores: { North: role } })]) });
export const ok = (body: object) => ({ body: { success: true, ...body } });

export const item = { uuid: "i1", productName: "Latte", quantity: 2, specialInstructions: "Extra hot", selectedOptions: [{ groupName: "Milk", optionName: "Oat", cost: 75 }], unitPrice: 575, subtotal: 1150 };
export const row = (uuid: string, status: string, extra: object = {}) => ({
    uuid, storeUuid: "s-North", orderNumber: `N-${uuid}`, orderType: "DINE_IN", status, tableNumber: "4", customerName: "Sam", createdAt: "2027-01-01T09:30:00.000Z",
    currency: "USD", totalAmount: 1242, items: [item], payments: [], ...extra,
});
export const paid = (extra: object = {}) => ({
    uuid: "p1", status: "COMPLETED", paymentMethod: "CASH", provider: null, amount: 1242, currency: "USD", amountTendered: 1500, changeGiven: 258, processedAt: "2027-01-01T09:31:00.000Z", paidAt: null, ...extra,
});
export const detail = (status: string, extra: object = {}) => ok({ order: {
    ...row("o1", status), customerPhone: null, customerNotes: null, subtotal: 1150, discountAmount: 0, taxAmount: 92, serviceCharge: 0, deliveryFee: 0, tipAmount: null,
    cancellationReason: null, payments: [paid()], refunds: [], statusHistory: [{ uuid: "h1", toStatus: "PAID", changedBy: "u1", reason: null, createdAt: "2027-01-01T09:31:00.000Z" }], ...extra,
} });
export const refund = (nextAction: string | null, extra: object = {}) => ({
    uuid: "r1", orderUuid: "o1", orderNumber: "N-o1", amount: 1000, currency: "USD", status: nextAction === "AWAITING_APPROVAL" ? "PENDING_APPROVAL" : "REQUESTED", reason: "Wrong drink",
    requestedBy: "u2", requestedAt: "2027-01-01T10:00:00.000Z", processedAt: null, failureReason: null, rejection: null, nextAction, ...extra,
});
export const drawers = ok({ data: [
    { uuid: "d0", status: "CLOSED", terminalId: "T0", drawerNumber: null, user: null },
    { uuid: "d1", status: "OPEN", terminalId: "T1", drawerNumber: null, user: { firstName: "Cy", lastName: "Till" } },
], meta: {} });
