import { RefundStatus } from "@prisma/client";
import { z } from "zod";
import { minorUnits, offlineCaptureSchema } from "./sync.validator.ts";
 
// ── Cashier Payment ─────────────────────────────────────────────────────────
 
export const processPaymentSchema = z
    .object({
        orderUuid: z.string().uuid(),
        paymentMethod: z.enum(["CASH", "CARD_TERMINAL"]),
        amount: minorUnits, // Must equal the order's total
        amountTendered: minorUnits.positive().optional(),
        changeGiven: minorUnits.optional(),
        // Cash taken while offline: says what was tendered instead of the two above
        offlineCapture: offlineCaptureSchema.optional(),
        terminalId: z.string().optional(),
        receiptNumber: z.string().optional(),
        notes: z.string().max(500).optional(),
    })
    .refine(
        (data) => {
            if (data.paymentMethod === "CASH" && !data.offlineCapture) {
                return data.amountTendered !== undefined && data.changeGiven !== undefined;
            }
            return true;
        },
        { message: "amountTendered and changeGiven required for CASH payments" }
    )
    .refine((data) => !data.offlineCapture || data.paymentMethod === "CASH", {
        message: "offlineCapture is for CASH payments",
        path: ["offlineCapture"],
    });
 
export const voidPaymentSchema = z.object({
    voidReason: z.string().min(10, "Void reason must be at least 10 characters"),
    managerPin: z.string().optional(),
});
 
export const correctPaymentSchema = z.object({
    correctAmount: z.number().positive(),
    correctionReason: z.string().min(10, "Correction reason must be at least 10 characters"),
});
 
export const openDrawerSchema = z.object({
    terminalId: z.string().min(1),
    openingBalance: z.number().min(0),
    storeUuid: z.string().uuid().optional(), 
});
 
export const closeDrawerSchema = z.object({
    actualCash: z.number().min(0),
    actualCard: z.number().min(0),
    closingNotes: z.string().max(500).optional(),
});

export const startPaymentSchema = z.object({
    orderUuid: z.string().uuid(),
    provider: z.enum(["STRIPE", "EVC_PLUS"]), // the ones PaymentProviderAdapter has
});
 
export const refundRequestSchema = z.object({
    orderUuid: z.string().uuid(),
    amount: z.number().int().positive().optional(), // Minor units; omitted: everything left
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(500),
});

export const refundRejectSchema = z.object({
    reason: z.string().trim().min(5, "Reason must be at least 5 characters").max(500),
});

export const listRefundsSchema = z
    .object({
        storeUuid: z.string().uuid().optional(),
        status: z.nativeEnum(RefundStatus).optional(),
        orderUuid: z.string().uuid().optional(),
        // Store-local calendar days, both included
        from: z.iso.date().optional(),
        to: z.iso.date().optional(),
        cursor: z.string().uuid().optional(),
        limit: z.coerce.number().int().min(1).max(100).default(50),
    })
    .refine((v) => !v.from || !v.to || v.from <= v.to, { message: "from must not be after to", path: ["from"] });
 
export const adminOverrideSchema = z.object({
    targetState: z.enum(["PAID", "FAILED", "CANCELLED", "REFUNDED"]),
    reason: z.string().min(10, "Admin override requires detailed reason"),
});