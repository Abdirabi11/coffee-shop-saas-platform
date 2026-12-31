// Enums here match backend/prisma/schema.prisma: scripts/check-prisma-enums.ts

export const PaymentMethod = {
    CASH: "CASH",
    CARD: "CARD",
    CARD_TERMINAL: "CARD_TERMINAL",
    STRIPE: "STRIPE",
    WALLET: "WALLET",
    EVC_PLUS: "EVC_PLUS",
    BANK_TRANSFER: "BANK_TRANSFER",
    APPLE_PAY: "APPLE_PAY",
    GOOGLE_PAY: "GOOGLE_PAY",
} as const;
export type PaymentMethod = (typeof PaymentMethod)[keyof typeof PaymentMethod];

export const PaymentStatus = {
    UNPAID: "UNPAID",
    PENDING: "PENDING",
    PROCESSING: "PROCESSING",
    AUTHORIZED: "AUTHORIZED",
    CAPTURED: "CAPTURED",
    COMPLETED: "COMPLETED",
    PAID: "PAID",
    FAILED: "FAILED",
    CANCELLED: "CANCELLED",
    VOIDED: "VOIDED",
    REFUNDED: "REFUNDED",
    PARTIALLY_REFUNDED: "PARTIALLY_REFUNDED",
    EXPIRED: "EXPIRED",
    RETRYING: "RETRYING",
} as const;
export type PaymentStatus = (typeof PaymentStatus)[keyof typeof PaymentStatus];

export const RefundStatus = {
    PENDING_APPROVAL: "PENDING_APPROVAL",
    REQUESTED: "REQUESTED",
    PROCESSING: "PROCESSING",
    REFUNDED: "REFUNDED",
    FAILED: "FAILED",
    PENDING: "PENDING",
    APPROVED: "APPROVED",
    COMPLETED: "COMPLETED",
    REJECTED: "REJECTED",
} as const;
export type RefundStatus = (typeof RefundStatus)[keyof typeof RefundStatus];

export const DrawerStatus = {
    OPEN: "OPEN",
    CLOSED: "CLOSED",
    RECONCILED: "RECONCILED",
    DEPOSITED: "DEPOSITED",
    RECONCILING: "RECONCILING",
} as const;
export type DrawerStatus = (typeof DrawerStatus)[keyof typeof DrawerStatus];
