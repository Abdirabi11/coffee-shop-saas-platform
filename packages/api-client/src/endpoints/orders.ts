import { defineEndpoint } from "../http/client.ts";
import { zDone } from "../schemas/common.ts";
import { z } from "zod";
import * as s from "../schemas/order.ts";

export const orders = {
    // Paid and not handed over yet, oldest first
    active: defineEndpoint({ method: "GET", path: "/api/order/active", scope: "tenant", query: z.object({ storeUuid: z.string() }), response: s.boardOrders }),
    // Managers; a shift supervisor gets a 403
    list: defineEndpoint({ method: "GET", path: "/api/order", scope: "tenant", query: s.listOrdersQuery, response: s.orderList }),
    get: defineEndpoint({ method: "GET", path: "/api/order/:orderUuid", scope: "tenant", response: s.orderDetail }),
    // 409 USE_CANCEL_ENDPOINT: it is paid, and a refund has to come with it
    setStatus: defineEndpoint({ method: "PATCH", path: "/api/order/:orderUuid/status", scope: "tenant", body: s.orderStatusBody, response: zDone }),
    cancel: defineEndpoint({ method: "POST", path: "/api/order/:orderUuid/cancel", scope: "tenant", body: s.cancelOrderBody, response: s.cancelledOrder }),
    // By payment: the one by order stops answering after a partial refund
    receipt: defineEndpoint({ method: "GET", path: "/api/financial/receipts/payment/:paymentUuid", scope: "tenant", response: s.receipt }),
};

export const refunds = {
    list: defineEndpoint({ method: "GET", path: "/api/financial/refunds", scope: "tenant", query: s.listRefundsQuery, response: s.refundList }),
    request: defineEndpoint({ method: "POST", path: "/api/financial/refunds", scope: "tenant", body: s.requestRefundBody, response: s.refund, idempotent: true }),
    approve: defineEndpoint({ method: "POST", path: "/api/financial/refunds/:refundUuid/approve", scope: "tenant", response: s.refund }),
    // By the one who requested it: withdraws it
    reject: defineEndpoint({ method: "POST", path: "/api/financial/refunds/:refundUuid/reject", scope: "tenant", body: s.rejectRefundBody, response: s.refund }),
    // These two can be repeated: once paid back, a refund can't be again
    payCash: defineEndpoint({ method: "POST", path: "/api/cashier/refunds/:refundUuid/pay-cash", scope: "tenant", body: s.payCashRefundBody, response: zDone }),
    markCardRefunded: defineEndpoint({ method: "POST", path: "/api/cashier/refunds/:refundUuid/mark-card-refunded", scope: "tenant", body: s.markCardRefundedBody, response: zDone }),
};

export const drawers = {
    // Of the latest 100 sessions; one open for longer than that is forgotten
    open: defineEndpoint({ method: "GET", path: "/api/staff/cash-drawer/history/:storeUuid", scope: "tenant", query: z.object({ limit: z.int() }), response: s.openDrawers }),
};
