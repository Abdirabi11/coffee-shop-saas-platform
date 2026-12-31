import bcrypt from "bcrypt";
import type { Payment } from "@prisma/client";
import prisma from "../../../config/prisma.ts"
import { EventBus } from "../../../events/eventBus.ts";
import { logWithContext } from "../../../infrastructure/observability/Logger.ts";
import { PaymentAnomalyDetector } from "../paymentAnomalyDetector.ts";
import { OrderStatusService } from "../../order/OrderStatus.service.ts";
import { InventoryOrderService } from "../../inventory/InventoryOrder.service.ts";
import { IdempotencyService } from "../../order/Idempotency.service.ts";
import { OfflineSyncService } from "../../staff/OfflineSync.service.ts";
import { AppError } from "../../../utils/AppError.ts";
import { isWithinOfflineWindow, type OfflineCapture } from "../../../validators/sync.validator.ts";

const PROCESS_ROUTE = "POST /payments/cashier/process";

interface ProcessCashierPaymentInput {
    orderUuid: string;
    tenantUuid: string;
    paymentMethod: "CASH" | "CARD_TERMINAL";
    amount: number;
    amountTendered?: number;
    changeGiven?: number;
    processedBy: string;
    deviceId: string;
    terminalId: string;
    ipAddress?: string;
    receiptNumber?: string;
    notes?: string;
    idempotencyKey: string;
    offlineCapture?: OfflineCapture;
    // The POS token's store; undefined for a normal login
    posStoreUuid?: string;
};

export class CashierPaymentService{
    static async processPayment(input: ProcessCashierPaymentInput) {
        // Not who sends it: a colleague may be unlocked by the time a till retries
        const requestHash = IdempotencyService.hashRequest({
            orderUuid: input.orderUuid,
            paymentMethod: input.paymentMethod,
            amount: input.amount,
            amountTendered: input.amountTendered,
            changeGiven: input.changeGiven,
            terminalId: input.terminalId,
            receiptNumber: input.receiptNumber,
            notes: input.notes,
            offlineCapture: input.offlineCapture,
        });

        const paid = await this.replay(input, requestHash);
        if (paid) return paid;
        try {
            return await this.takePayment(input, requestHash);
        } catch (error) {
            // The same request may have gone through while this one ran
            const paidMeanwhile = await this.replay(input, requestHash);
            if (paidMeanwhile) return paidMeanwhile;
            throw error;
        }
    }

    // The payment an earlier request with this key made (dates as ISO strings)
    private static async replay(input: ProcessCashierPaymentInput, requestHash: string): Promise<Payment | null> {
        try {
            const stored = await IdempotencyService.check(input.tenantUuid, input.idempotencyKey, PROCESS_ROUTE, requestHash);
            return stored && (JSON.parse(stored.response) as Payment);
        } catch (error) {
            if (error instanceof Error && error.message === "IDEMPOTENCY_KEY_MISMATCH") {
                throw new AppError(409, "IDEMPOTENCY_KEY_MISMATCH", "This Idempotency-Key was used for a different payment");
            }
            throw error;
        }
    }

    // Who took the cash of an offline sale, once the capture holds up. The
    // order was accepted within the offline window, so a late payment for it
    // is not refused for its age.
    private static async offlineCashier(
        input: ProcessCashierPaymentInput,
        capture: OfflineCapture,
        order: { storeUuid: string; syncSource: string }
    ): Promise<string> {
        if (input.paymentMethod !== "CASH" || input.posStoreUuid !== order.storeUuid || order.syncSource !== "CLIENT") {
            throw new AppError(403, "OFFLINE_CAPTURE_NOT_ALLOWED", "offlineCapture is for the cash of an offline sale, sent from its store's till");
        }
        if (capture.amountTendered - capture.changeGiven !== capture.collectedAmount) {
            throw new AppError(400, "OFFLINE_CAPTURE_INVALID", "amountTendered - changeGiven must equal collectedAmount");
        }
        const soldAt = new Date(capture.soldAt);
        if (soldAt > new Date() && !isWithinOfflineWindow(soldAt)) {
            throw new AppError(400, "OFFLINE_SALE_TIME_INVALID", "soldAt is in the future");
        }
        return OfflineSyncService.resolveActor({
            tenantUuid: input.tenantUuid,
            userUuid: input.processedBy,
            posStoreUuid: input.posStoreUuid,
            storeUuid: order.storeUuid,
            actorUserUuid: capture.cashierUserUuid,
        });
    }

    private static async takePayment(input: ProcessCashierPaymentInput, requestHash: string) {
        const order = await prisma.order.findFirst({
            where: { uuid: input.orderUuid, tenantUuid: input.tenantUuid },
            include: { payments: true, items: true },
        });
    
        if (!order) {
            throw new Error("ORDER_NOT_FOUND");
        }
        if (order.payments.length > 0) {
            throw new Error("PAYMENT_ALREADY_EXISTS");
        }
        // e.g. a CANCELLED order (stock already released) must not become PAID
        if (!OrderStatusService.canTransition(order.status, "PAID")) {
            throw new Error(`ORDER_NOT_PAYABLE: ${order.status}`);
        }
        // if (order.status !== "READY") {
        //     throw new Error(`INVALID_ORDER_STATUS: ${order.status}`);
        // }
    
        const capture = input.offlineCapture;
        const processedBy = capture ? await this.offlineCashier(input, capture, order) : input.processedBy;
        const { amountTendered, changeGiven } = capture ?? input;
        // The order is owed at the server's price; what the till really took
        // is kept with the payment and shows up in the drawer count
        const variance = capture ? capture.collectedAmount - order.totalAmount : 0;

        // Cash-specific validations
        if (input.paymentMethod === "CASH" && !capture) {
            if (!input.amountTendered) {
                throw new Error("AMOUNT_TENDERED_REQUIRED");
            }
            if (input.amountTendered < order.totalAmount) {
                throw new Error("INSUFFICIENT_AMOUNT_TENDERED");
            }
        
            const expectedChange = input.amountTendered - order.totalAmount;
            if (input.changeGiven !== expectedChange) {
                throw new Error(
                    `CHANGE_CALCULATION_ERROR: Expected ${expectedChange}, got ${input.changeGiven}`
                );
            }
        };
 
        if (input.amount !== order.totalAmount) {
            throw new Error(
                `AMOUNT_MISMATCH: Payment ${input.amount} vs order ${order.totalAmount}`
            );
        };
 
        // Create payment in transaction
        const payment = await prisma.$transaction(async (tx) => {
            await IdempotencyService.claim(tx, input.tenantUuid, input.idempotencyKey, PROCESS_ROUTE, requestHash);

            // Same order lock as OrderModificationService: the amounts checked
            // above must still be the order's when the payment is recorded
            const [locked] = await tx.$queryRaw<Array<{ totalAmount: number; status: string }>>`
                SELECT "totalAmount", "status"::text AS "status" FROM "Order" WHERE "uuid" = ${input.orderUuid} FOR UPDATE
            `;
            if (!locked || locked.totalAmount !== order.totalAmount || locked.status !== order.status) {
                throw new Error("ORDER_CHANGED");
            }

            // The open drawer at this terminal, locked like closeDrawer locks
            // it. If a close took the lock first, Postgres re-checks
            // status = 'OPEN' after the wait and finds no row: the payment
            // can't land on a drawer that has just been counted and closed.
            const [drawer] = await tx.$queryRaw<Array<{ uuid: string }>>`
                SELECT "uuid" FROM "CashDrawer"
                WHERE "tenantUuid" = ${input.tenantUuid}
                  AND "storeUuid" = ${order.storeUuid}
                  AND "terminalId" = ${input.terminalId}
                  AND "status" = 'OPEN'
                ORDER BY "openedAt" ASC
                LIMIT 1
                FOR UPDATE
            `;
            // Cash taken with no open drawer belongs to no count: refuse it.
            // Card payments don't touch the cash, so they go ahead unlinked.
            if (input.paymentMethod === "CASH" && !drawer) {
                throw new Error("NO_OPEN_DRAWER");
            }

            const payment = await tx.payment.create({
                data: {
                    orderUuid: input.orderUuid,
                    tenantUuid: order.tenantUuid,
                    storeUuid: order.storeUuid,
            
                    amount: order.totalAmount,
                    currency: order.currency,
                    subtotal: order.subtotal,
                    tax: order.taxAmount,
                    discount: order.discountAmount,
            
                    paymentFlow: "CASHIER",
                    paymentMethod: input.paymentMethod,
                    status: "COMPLETED",
            
                    amountTendered,
                    changeGiven,

                    // The open drawer at this terminal: closeDrawer counts
                    // expected cash from the payments linked here
                    drawerUuid: drawer?.uuid,
        
                    processedBy,
                    processedAt: new Date(),
                    deviceId: input.deviceId,
                    terminalId: input.terminalId,
                    ipAddress: input.ipAddress,
            
                    receiptNumber: input.receiptNumber,
                    receiptPrinted: false,
            
                    snapshot: {
                        notes: input.notes,
                        terminalId: input.terminalId,
                        drawerSessionUuid: drawer?.uuid,
                        ...(capture && { offlineCapture: { ...capture, variance, syncedBy: input.processedBy } }),
                    },
                    orderSnapshot: {
                        orderNumber: order.orderNumber,
                        items: order.items,
                    },
                    pricingRules: {
                        subtotal: order.subtotal,
                        tax: order.taxAmount,
                        discount: order.discountAmount,
                    },
                },
            });
        
            // Mark order as paid
            await tx.order.update({
                where: { uuid: input.orderUuid },
                data: {
                    status: "PAID",
                    paymentStatus: "COMPLETED",
                },
            });
    
            // Update cash drawer
            if (drawer) {
                // The order's total, as closeDrawer counts it: tendered less
                // change is the same, except for an offline sale whose price
                // changed. That difference is the drawer's variance.
                const netCashAdded = input.paymentMethod === "CASH" ? order.totalAmount : 0;
        
                await tx.cashDrawer.update({
                    where: { uuid: drawer.uuid },
                    data: {
                        expectedCash: {
                            increment: netCashAdded,
                        },
                        expectedCard: {
                            increment:
                                input.paymentMethod === "CARD_TERMINAL"
                                ? order.totalAmount
                                : 0,
                        },
                        cashSalesCount: {
                            increment: input.paymentMethod === "CASH" ? 1 : 0,
                        },
                        cardSalesCount: {
                            increment: input.paymentMethod === "CARD_TERMINAL" ? 1 : 0,
                        },
                        totalSales: { increment: order.totalAmount },
                    },
                });
            }
    
            // Audit snapshot
            await tx.paymentAuditSnapshot.create({
                data: {
                    tenantUuid: order.tenantUuid,
                    paymentUuid: payment.uuid,
                    orderUuid: order.uuid,
                    storeUuid: order.storeUuid,
                    reason: "PAYMENT_CAPTURED",
                    triggeredBy: input.processedBy,
                    beforeStatus: null,
                    afterStatus: "COMPLETED",
                    paymentState: payment,
                    orderState: order,
                    metadata: {
                        paymentMethod: input.paymentMethod,
                        deviceId: input.deviceId,
                        terminalId: input.terminalId,
                    },
                },
            });

            if (variance !== 0) {
                await tx.auditLog.create({
                    data: {
                        tenantUuid: order.tenantUuid,
                        storeUuid: order.storeUuid,
                        userUuid: input.processedBy,
                        performedBy: input.processedBy,
                        action: "OFFLINE_SALE_VARIANCE",
                        category: "FINANCIAL",
                        entityType: "PAYMENT",
                        entityUuid: payment.uuid,
                        targetType: "PAYMENT",
                        targetUuid: payment.uuid,
                        metadata: {
                            orderUuid: order.uuid,
                            cashierUserUuid: processedBy,
                            collectedAmount: capture?.collectedAmount,
                            totalAmount: order.totalAmount,
                            variance,
                        },
                        ipAddress: input.ipAddress ?? "unknown",
                        userAgent: "pos",
                    },
                });
            }

            await IdempotencyService.complete(tx, input.tenantUuid, input.idempotencyKey, PROCESS_ROUTE, payment, 201);
        
            return payment;
        });
        
        // The order went to PAID in the transaction above; announce it like
        // every other status change (the kitchen gets the order from this)
        EventBus.emit("ORDER_STATUS_CHANGED", {
            orderUuid: payment.orderUuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            from: order.status,
            to: "PAID",
            timestamp: new Date(),
        });

        EventBus.emit("CASHIER_PAYMENT_COMPLETED", {
            paymentUuid: payment.uuid,
            orderUuid: payment.orderUuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            amount: payment.amount,
            paymentMethod: payment.paymentMethod,
            processedBy,
            timestamp: payment.processedAt, // FIX #2: Was `payment.declaredAt`
            terminalId: input.terminalId,
        });
 
        // Run anomaly detection (async — doesn't block response)
        setImmediate(() => {
            PaymentAnomalyDetector.analyze(payment.uuid).catch((err) => {
                logWithContext("error", "[AnomalyDetection] Failed", {
                    paymentUuid: payment.uuid,
                    error: err.message,
                });
            });
        });
    
        logWithContext("info", "[CashierPayment] Processed", {
            paymentUuid: payment.uuid,
            orderUuid: order.uuid,
            method: input.paymentMethod,
            amount: order.totalAmount,
        });
 
        return payment;
    }

    //Void payment (requires manager role)
    static async voidPayment(input: {
        tenantUuid: string;
        paymentUuid: string;
        voidedBy: string;
        voidReason: string;
        managerPin?: string;
        managerUuid: string;  
    }) {
        if (!input.voidReason || input.voidReason.trim().length < 10) {
            throw new Error("VOID_REASON_TOO_SHORT");
        }

        if (!input.managerPin || !input.managerUuid) {
            throw new Error("MANAGER_AUTHORIZATION_REQUIRED");
        }

        const manager = await prisma.user.findUnique({
            where: { uuid: input.managerUuid },
            select: { uuid: true, pinHash: true, globalRole: true },
        });

        if (!manager || !manager.pinHash) {
            throw new Error("MANAGER_PIN_NOT_SET");
        };

        const pinValid = await bcrypt.compare(input.managerPin, manager.pinHash);

        if (!pinValid) {
            // Log failed attempt for security auditing
            logWithContext("warn", "[CashierPayment] Void PIN failed", {
                paymentUuid: input.paymentUuid,
                attemptedBy: input.voidedBy,
                managerUuid: input.managerUuid,
            });
            throw new Error("INVALID_MANAGER_PIN");
        }

        const payment = await prisma.payment.findFirst({
            where: { uuid: input.paymentUuid, tenantUuid: input.tenantUuid },
            include: { order: true },
        });

        if (!payment) {
            throw new Error("PAYMENT_NOT_FOUND");
        };

        if (manager.globalRole !== "SUPER_ADMIN") {
            const managerStore = await prisma.userStore.findUnique({
                where: {
                    userUuid_storeUuid: {
                        userUuid: input.managerUuid,
                        storeUuid: payment.storeUuid,
                    },
                },
                select: { role: true, isActive: true },
            });

            const VOID_AUTHORIZED_ROLES = ["ADMIN", "MANAGER", "STORE_MANAGER"];

            if (!managerStore || !managerStore.isActive || !VOID_AUTHORIZED_ROLES.includes(managerStore.role)) {
                throw new Error("INSUFFICIENT_ROLE_FOR_VOID");
            }

            // And still a member of the business: someone removed before
            // removal also ended store assignments still has an active one
            const managerMembership = await prisma.tenantUser.findFirst({
                where: { tenantUuid: payment.tenantUuid, userUuid: input.managerUuid, isActive: true },
                select: { uuid: true },
            });
            if (!managerMembership) {
                throw new Error("INSUFFICIENT_ROLE_FOR_VOID");
            }
        }

        if (payment.status !== "COMPLETED") {
            throw new Error(`CANNOT_VOID_STATUS: ${payment.status}`);
        }

        // Void window: 24 hours
        const paymentAge = Date.now() - (payment.processedAt?.getTime() ?? payment.createdAt.getTime());
        const MAX_VOID_AGE = 24 * 60 * 60 * 1000;

        if (paymentAge > MAX_VOID_AGE) {
            throw new Error("PAYMENT_TOO_OLD_TO_VOID");
        }

        const voided = await prisma.$transaction(async (tx) => {
            // Claim the void atomically: the COMPLETED check above is only a
            // fast path. Of two concurrent voids exactly one matches here; the
            // other throws and rolls back before touching the drawer, so the
            // drawer is reversed and PAYMENT_VOIDED (stock restore) emitted once.
            const claimed = await tx.payment.updateMany({
                where: { uuid: input.paymentUuid, tenantUuid: input.tenantUuid, status: "COMPLETED" },
                data: {
                    status: "VOIDED",
                    voidedBy: input.voidedBy,
                    voidedAt: new Date(),
                    voidReason: input.voidReason,
                },
            });
            if (claimed.count === 0) {
                throw new Error("CANNOT_VOID_STATUS: already voided or changed");
            }

            const updated = await tx.payment.findUniqueOrThrow({
                where: { uuid: input.paymentUuid },
            });

            // The order can never be paid again (one Payment per order, and
            // this one is now VOIDED), so it ends here: CANCELLED, not back
            // to READY/unpaid as before, which left it stuck. Stock it still
            // holds as a reservation is released now; stock already sold
            // comes back through the PAYMENT_VOIDED listener.
            const [lockedOrder] = await tx.$queryRaw<Array<{ status: string }>>`
                SELECT "status"::text AS "status" FROM "Order" WHERE "uuid" = ${payment.orderUuid} FOR UPDATE
            `;
            const fromStatus = lockedOrder?.status ?? payment.order.status;
            const cancelledAt = new Date();

            const updatedOrder = await tx.order.update({
                where: { uuid: payment.orderUuid },
                data: {
                    status: "CANCELLED",
                    paymentStatus: "VOIDED",
                    cancelledAt,
                    cancelledBy: input.voidedBy,
                    cancellationReason: `PAYMENT_VOIDED: ${input.voidReason}`,
                },
            });

            await tx.orderStatusHistory.create({
                data: {
                    tenantUuid: payment.tenantUuid,
                    orderUuid: payment.orderUuid,
                    fromStatus: fromStatus as any,
                    toStatus: "CANCELLED",
                    changedBy: input.voidedBy,
                    reason: "PAYMENT_VOIDED",
                    notes: input.voidReason,
                },
            });

            await InventoryOrderService.releaseForOrder({ orderUuid: payment.orderUuid, tx });

            const drawer = await tx.cashDrawer.findFirst({
                where: {
                    storeUuid: payment.storeUuid,
                    terminalId: payment.terminalId,
                    status: "OPEN",
                    tenantUuid: payment.tenantUuid,
                },
            });

            if (drawer) {
                const cashToReverse =
                    payment.paymentMethod === "CASH"
                        ? (payment.amountTendered ?? 0) - (payment.changeGiven ?? 0)
                        : 0;

                await tx.cashDrawer.update({
                    where: { uuid: drawer.uuid },
                    data: {
                        expectedCash: { decrement: cashToReverse },
                        expectedCard: {
                            decrement: payment.paymentMethod === "CARD_TERMINAL" ? payment.amount : 0,
                        },
                        cashSalesCount: {
                            decrement: payment.paymentMethod === "CASH" ? 1 : 0,
                        },
                        cardSalesCount: {
                            decrement: payment.paymentMethod === "CARD_TERMINAL" ? 1 : 0,
                        },
                        totalSales: { decrement: payment.amount },
                    },
                });
            }

            await tx.paymentAuditSnapshot.create({
                data: {
                    tenantUuid: payment.tenantUuid,
                    paymentUuid: payment.uuid,
                    orderUuid: payment.orderUuid,
                    storeUuid: payment.storeUuid,
                    reason: "PAYMENT_VOIDED",
                    triggeredBy: input.voidedBy,
                    beforeStatus: "COMPLETED",
                    afterStatus: "VOIDED",
                    paymentState: updated,
                    orderState: updatedOrder, 
                    metadata: {
                        voidReason: input.voidReason,
                        authorizedBy: input.managerUuid,
                    },
                },
            });

            return { updated, fromStatus };
        });
        const { updated, fromStatus } = voided;

        // The order left the kitchen's queue: tell screens and the customer
        EventBus.emit("ORDER_STATUS_CHANGED", {
            orderUuid: updated.orderUuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            from: fromStatus,
            to: "CANCELLED",
            timestamp: new Date(),
        });

        EventBus.emit("ORDER_CANCELLED", {
            orderUuid: updated.orderUuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            fromStatus,
            refundRequested: false, // the void itself returns the money
            reason: `PAYMENT_VOIDED: ${input.voidReason}`,
            cancelledBy: input.voidedBy,
        });

        EventBus.emit("PAYMENT_VOIDED", {
            paymentUuid: updated.uuid,
            orderUuid: updated.orderUuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            voidedBy: input.voidedBy,
            authorizedBy: input.managerUuid,
            voidReason: input.voidReason,
        });

        logWithContext("warn", "[CashierPayment] Voided", {
            paymentUuid: updated.uuid,
            voidedBy: input.voidedBy,
            authorizedBy: input.managerUuid,
            reason: input.voidReason,
        });

        return updated;
    }

    //Correct payment amount (rare - accounting errors)
    static async correctPayment(input: {
        paymentUuid: string;
        correctAmount: number;
        correctedBy: string;
        correctionReason: string;
        tenantUuid: string;
    }) {
        if (!input.correctionReason || input.correctionReason.trim().length < 10) {
            throw new Error("CORRECTION_REASON_TOO_SHORT");
        }

        const payment = await prisma.payment.findUnique({
            where: {
                uuid: input.paymentUuid,
                tenantUuid: input.tenantUuid,
            },
            include: { order: true },
        });

        if (!payment) {
            throw new Error("PAYMENT_NOT_FOUND");
        }

        if (payment.status !== "COMPLETED") {
            throw new Error(`CANNOT_CORRECT_STATUS: ${payment.status}`);
        }

        // Don't allow correction to the same amount
        if (payment.amount === input.correctAmount) {
            throw new Error("CORRECTION_AMOUNT_UNCHANGED");
        }

        // Correction must be positive
        if (input.correctAmount <= 0) {
            throw new Error("CORRECTION_AMOUNT_INVALID");
        }

        const updated = await prisma.$transaction(async (tx) => {
            const updated = await tx.payment.update({
                where: { uuid: input.paymentUuid },
                data: {
                    originalAmount: payment.amount,
                    amount: input.correctAmount,
                    correctedBy: input.correctedBy,
                    correctedAt: new Date(),
                    correctionReason: input.correctionReason,
                },
            });

            // Sync order total if amount changed
            const updatedOrder = await tx.order.update({
                where: { uuid: payment.orderUuid },
                data: {
                    totalAmount: input.correctAmount,
                },
            });

            // Adjust cash drawer if one is open
            const drawer = await tx.cashDrawer.findFirst({
                where: {
                    storeUuid: payment.storeUuid,
                    terminalId: payment.terminalId,
                    status: "OPEN",
                    tenantUuid: payment.tenantUuid,
                },
            });

            if (drawer) {
                const amountDiff = input.correctAmount - payment.amount;

                if (payment.paymentMethod === "CASH") {
                    await tx.cashDrawer.update({
                        where: { uuid: drawer.uuid },
                        data: {
                            expectedCash: { increment: amountDiff },
                            totalSales: { increment: amountDiff },
                        },
                    });
                } else if (payment.paymentMethod === "CARD_TERMINAL") {
                    await tx.cashDrawer.update({
                        where: { uuid: drawer.uuid },
                        data: {
                            expectedCard: { increment: amountDiff },
                            totalSales: { increment: amountDiff },
                        },
                    });
                }
            }

            // ✅ Audit snapshot — captures both post-update states
            await tx.paymentAuditSnapshot.create({
                data: {
                    tenantUuid: payment.tenantUuid,
                    paymentUuid: payment.uuid,
                    orderUuid: payment.orderUuid,
                    storeUuid: payment.storeUuid,
                    reason: "PAYMENT_CORRECTED",
                    triggeredBy: input.correctedBy,
                    beforeStatus: payment.status,
                    afterStatus: updated.status,
                    paymentState: updated,
                    orderState: updatedOrder,
                    metadata: {
                        originalAmount: payment.amount,
                        correctedAmount: input.correctAmount,
                        correctionReason: input.correctionReason,
                        amountDifference: input.correctAmount - payment.amount,
                    },
                },
            });

            return updated;
        });

        EventBus.emit("PAYMENT_CORRECTED", {
            paymentUuid: updated.uuid,
            tenantUuid: payment.tenantUuid,
            storeUuid: payment.storeUuid,
            originalAmount: payment.amount,
            correctedAmount: input.correctAmount,
            correctedBy: input.correctedBy,
        });

        logWithContext("warn", "[CashierPayment] Corrected", {
            paymentUuid: updated.uuid,
            originalAmount: payment.amount,
            correctedAmount: input.correctAmount,
            correctedBy: input.correctedBy,
        });

        return updated;
    }
};