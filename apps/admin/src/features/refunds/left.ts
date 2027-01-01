import type { schemas } from "@coffee-shop/api-client";

// As in Refund.service.ts. No endpoint says what is left, so it is worked out
// from the order's own payment and refunds; the server checks the amount again.
const COMMITTED = ["PENDING_APPROVAL", "REQUESTED", "PROCESSING", "COMPLETED"];
const REFUNDABLE = ["PAID", "COMPLETED", "PARTIALLY_REFUNDED"];

export function refundState({ payments, refunds }: Pick<schemas.OrderDetail, "payments" | "refunds">) {
    const payment = payments[0];
    const committed = refunds.filter(({ status }) => COMMITTED.includes(status)).reduce((sum, { amount }) => sum + amount, 0);
    return { committed, left: payment && REFUNDABLE.includes(payment.status) ? Math.max(0, payment.amount - committed) : 0 };
}
