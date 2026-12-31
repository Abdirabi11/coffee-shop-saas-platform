import type { Request, Response } from "express";
import { CashierPaymentService } from "../../services/payment/cashier/payment.cashier.service.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { RefundService } from "../../services/payment/Refund.service.ts";
import { AppError } from "../../utils/AppError.ts";
import { correctPaymentSchema, processPaymentSchema, voidPaymentSchema } from "../../validators/payment.validator.ts";

 
// Store roles that may pay a refund out of someone else's drawer
const REFUND_SUPERVISOR_ROLES = new Set([
    "SHIFT_SUPERVISOR", "MANAGER", "STORE_MANAGER", "ADMIN", "TENANT_ADMIN", "OWNER", "SUPER_ADMIN",
]);

export class CashierPaymentController {
    // POST /api/v1/payments/cashier/process
    static async processPayment(req: Request, res: Response) {
        try {
            const staff = req.user;
            if (!staff) {
                return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            };
        
            // Role at this payment's store is enforced by checkRole on the route
        
            // Verified by requireTenantContext (not the raw JWT claim)
            const tenantUuid = req.tenant?.uuid;
            if (!tenantUuid) {
                return res.status(400).json({ success: false, error: "TENANT_CONTEXT_REQUIRED" });
            };
        
            const parsed = processPaymentSchema.safeParse(req.body);
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: "VALIDATION_ERROR",
                    details: parsed.error.format(),
                });
            }
    
            const idempotencyKey = req.headers["idempotency-key"] as string;
            if (!idempotencyKey) {
                return res.status(400).json({ success: false, error: "IDEMPOTENCY_KEY_REQUIRED" });
            }
        
            const deviceId = (req.headers["x-device-id"] as string) || "unknown";
            const terminalId = parsed.data.terminalId || deviceId;
            const ipAddress = req.ip || req.socket.remoteAddress || "unknown";
        
            const payment = await CashierPaymentService.processPayment({
                tenantUuid,
                orderUuid: parsed.data.orderUuid,
                paymentMethod: parsed.data.paymentMethod,
                amount: parsed.data.amount,
                amountTendered: parsed.data.amountTendered,
                changeGiven: parsed.data.changeGiven,
                processedBy: staff.userUuid,
                deviceId,
                terminalId,
                ipAddress,
                receiptNumber: parsed.data.receiptNumber,
                notes: parsed.data.notes,
                idempotencyKey,
                offlineCapture: parsed.data.offlineCapture,
                posStoreUuid: staff.scope === "pos" ? staff.storeUuid : undefined,
            });
        
            return res.status(201).json({
                success: true,
                data: {
                    uuid: payment.uuid,
                    orderUuid: payment.orderUuid,
                    amount: payment.amount,
                    currency: payment.currency,
                    paymentMethod: payment.paymentMethod,
                    status: payment.status,
                    processedAt: payment.processedAt,
                    receiptNumber: payment.receiptNumber,
                    changeGiven: payment.changeGiven,
                },
            });
        } catch (error: any) {
            if (error instanceof AppError) throw error;
            logWithContext("error", "[CashierPaymentController] processPayment failed", {
                error: error.message,
            });
            return res.status(CashierPaymentController.errorToStatus(error)).json({
                success: false,
                error: error.message,
            });
        }
    }
    
    // POST /api/v1/payments/cashier/:paymentUuid/void
    static async voidPayment(req: Request, res: Response) {
        try {
            const staff = req.user;
            if (!staff) {
                return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            }
        
            // Role at this payment's store is enforced by checkRole on the route
        
            const { paymentUuid } = req.params;
        
            const parsed = voidPaymentSchema.safeParse(req.body);
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: "VALIDATION_ERROR",
                    details: parsed.error.format(),
                });
            }
        
            const tenantUuid = req.tenant?.uuid;
            if (!tenantUuid) {
                return res.status(400).json({ success: false, error: "TENANT_CONTEXT_REQUIRED" });
            }

            // The authenticated manager authorizes the void with their own PIN
            const payment = await CashierPaymentService.voidPayment({
                tenantUuid,
                paymentUuid,
                voidedBy: staff.userUuid,
                voidReason: parsed.data.voidReason,
                managerPin: parsed.data.managerPin,
                managerUuid: staff.userUuid,
            });
        
            return res.status(200).json({
                success: true,
                data: {
                    uuid: payment.uuid,
                    status: payment.status,
                    voidedAt: payment.voidedAt,
                    voidReason: payment.voidReason,
                },
            });
        } catch (error: any) {
            logWithContext("error", "[CashierPaymentController] voidPayment failed", {
                error: error.message,
            });
            return res.status(CashierPaymentController.errorToStatus(error)).json({
                success: false,
                error: error.message,
            });
        }
    }
    
    // POST /api/v1/payments/cashier/:paymentUuid/correct
    static async correctPayment(req: Request, res: Response) {
        try {
            const staff = req.user;
            if (!staff) {
                return res.status(401).json({ success: false, error: "UNAUTHORIZED" });
            }
        
            // Role at this payment's store is enforced by checkRole on the route
        
            const { paymentUuid } = req.params;
        
            const parsed = correctPaymentSchema.safeParse(req.body);
            if (!parsed.success) {
                return res.status(400).json({
                    success: false,
                    error: "VALIDATION_ERROR",
                    details: parsed.error.format(),
                });
            }
        
            const tenantUuid = req.tenant?.uuid;
            if (!tenantUuid) {
                return res.status(400).json({ success: false, error: "TENANT_CONTEXT_REQUIRED" });
            }

            const payment = await CashierPaymentService.correctPayment({
                tenantUuid,
                paymentUuid,
                correctAmount: parsed.data.correctAmount,
                correctedBy: staff.userUuid,
                correctionReason: parsed.data.correctionReason,
            });
    
            return res.status(200).json({
                success: true,
                data: {
                    uuid: payment.uuid,
                    originalAmount: payment.originalAmount,
                    amount: payment.amount,
                    correctedAt: payment.correctedAt,
                },
            });
        } catch (error: any) {
            logWithContext("error", "[CashierPaymentController] correctPayment failed", {
                error: error.message,
            });
            return res.status(CashierPaymentController.errorToStatus(error)).json({
                success: false,
                error: error.message,
            });
        }
    }
    
    // POST /api/cashier/refunds/:refundUuid/pay-cash
    // Body: { drawerUuid } - the open drawer the cash comes out of
    static async payCashRefund(req: Request, res: Response) {
        try {
            const { refundUuid } = req.params;
            const { drawerUuid } = req.body ?? {};
            if (typeof drawerUuid !== "string" || !drawerUuid) {
                return res.status(400).json({ success: false, error: "DRAWER_REQUIRED" });
            }

            const refund = await RefundService.payCashRefund({
                tenantUuid: req.tenant!.uuid,
                refundUuid,
                drawerUuid,
                paidBy: req.user!.userUuid,
                // Supervisors may pay out of another person's drawer
                actorIsSupervisor: (req.access?.roles ?? []).some((r) => REFUND_SUPERVISOR_ROLES.has(r)),
            });

            return res.status(200).json({ success: true, data: refund });
        } catch (error: any) {
            logWithContext("error", "[CashierPayment] Cash refund payout failed", { error: error.message });
            return res.status(CashierPaymentController.errorToStatus(error)).json({
                success: false,
                error: error.message,
            });
        }
    }

    // POST /api/cashier/refunds/:refundUuid/mark-card-refunded
    // Body: { terminalReference? } - the card reader's reference for the return
    static async markCardRefunded(req: Request, res: Response) {
        try {
            const { refundUuid } = req.params;
            const { terminalReference } = req.body ?? {};
            if (terminalReference !== undefined && (typeof terminalReference !== "string" || terminalReference.length > 100)) {
                return res.status(400).json({ success: false, error: "INVALID_TERMINAL_REFERENCE" });
            }

            const refund = await RefundService.markCardRefunded({
                tenantUuid: req.tenant!.uuid,
                refundUuid,
                markedBy: req.user!.userUuid,
                terminalReference: terminalReference || undefined,
            });

            return res.status(200).json({ success: true, data: refund });
        } catch (error: any) {
            logWithContext("error", "[CashierPayment] Card-terminal refund mark failed", { error: error.message });
            return res.status(CashierPaymentController.errorToStatus(error)).json({
                success: false,
                error: error.message,
            });
        }
    }

    private static errorToStatus(error: any): number {
        const msg = error.message || "";
        if (msg.includes("NOT_FOUND")) return 404;
        if (msg.includes("ALREADY_EXISTS") || msg.includes("ALREADY_OPEN") || msg.includes("NOT_PAYABLE") || msg === "ORDER_CHANGED" || msg === "NO_OPEN_DRAWER") return 409;
        if (msg === "INSUFFICIENT_DRAWER_CASH" || msg === "NOT_A_CASH_REFUND" || msg === "NOT_A_CARD_TERMINAL_REFUND") return 409;
        if (msg === "REFUND_AMOUNT_EXCEEDS_LIMIT" || msg === "PAYMENT_NOT_REFUNDABLE") return 409;
        if (msg === "DRAWER_NOT_YOURS" || msg === "DRAWER_WRONG_STORE") return 403;
        // Payment is no longer COMPLETED (e.g. lost a concurrent void)
        if (msg.includes("CANNOT_VOID_STATUS") || msg.includes("CANNOT_CORRECT_STATUS")) return 409;
        if (msg.includes("TOO_OLD") || msg.includes("INVALID") || msg.includes("MISMATCH")) return 400;
        if (msg.includes("FORBIDDEN") || msg.includes("LOCKED")) return 403;
        return 500;
    }
}