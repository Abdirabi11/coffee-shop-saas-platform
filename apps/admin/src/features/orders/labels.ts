import { formatInStoreTz } from "@coffee-shop/api-client";

const LABELS: Record<string, string> = {
    // Orders. PENDING is also a payment that isn't finished.
    PENDING: "Not paid", PAID: "Paid", PREPARING: "Preparing", READY: "Ready", COMPLETED: "Completed", PAYMENT_FAILED: "Payment failed", CANCELLED: "Cancelled",
    DINE_IN: "Dine in", TAKEAWAY: "Takeaway", DELIVERY: "Delivery", CURBSIDE: "Curbside",
    CASH: "Cash", CARD: "Card", CARD_TERMINAL: "Card reader", STRIPE: "Card online", EVC_PLUS: "EVC Plus", WALLET: "Wallet",
};
const PAYMENT: Record<string, string> = {
    COMPLETED: "Paid", PENDING: "Waiting for payment", PROCESSING: "Being processed", FAILED: "Failed", VOIDED: "Voided",
    REFUNDED: "Refunded", PARTIALLY_REFUNDED: "Partly refunded", EXPIRED: "Expired",
};
const REFUND: Record<string, string> = {
    PENDING_APPROVAL: "Waiting for approval", REQUESTED: "Not paid back yet", PROCESSING: "Being sent", COMPLETED: "Paid back", FAILED: "Failed", REJECTED: "Rejected",
};

// A value the server added later: "ON_HOLD" becomes "On hold"
const words = (value: string) => value.charAt(0) + value.slice(1).toLowerCase().replaceAll("_", " ");
export const label = (value: string) => LABELS[value] ?? words(value);
export const paymentLabel = (status: string) => PAYMENT[status] ?? label(status);
export const refundLabel = (status: string) => REFUND[status] ?? words(status);

export const clock = (at: string, timezone: string) => formatInStoreTz(at, timezone, { hour: "numeric", minute: "2-digit" });
