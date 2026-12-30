import type { Request, Response } from "express";
import { RefundService } from "../../services/payment/Refund.service.ts";
import { AppError } from "../../utils/AppError.ts";

// RefundService throws plain errors named after their code
const REFUND_ERRORS: Record<string, [status: number, message: string]> = {
    ORDER_NOT_FOUND: [404, "Order not found"],
    NO_PAYMENT_FOUND: [404, "This order has no payment"],
    REFUND_NOT_FOUND: [404, "Refund not found"],
    INVALID_REFUND_AMOUNT: [400, "The amount must be a positive whole number of minor units"],
    REFUND_AMOUNT_EXCEEDS_LIMIT: [409, "The amount is more than what is left to refund"],
    NOTHING_TO_REFUND: [409, "Everything paid is already refunded or being refunded"],
    PAYMENT_NOT_REFUNDABLE: [409, "This payment can't be refunded in its current state"],
    REFUND_SELF_APPROVAL_NOT_ALLOWED: [403, "Someone else has to approve a refund you requested"],
    REFUND_NOT_PENDING_APPROVAL: [409, "This refund isn't waiting for approval"],
    REFUND_ALREADY_DECIDED: [409, "Someone else just decided on this refund"],
};

function clientError(error: unknown): unknown {
    const code = error instanceof Error ? error.message.split(":")[0] : "";
    const known = REFUND_ERRORS[code];
    return known ? new AppError(known[0], code, known[1]) : error;
}

function tenantOf(req: Request) {
    // Super admins may arrive without one
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    return req.tenant.uuid;
}

const refundOf = (req: Request) => ({ tenantUuid: tenantOf(req), refundUuid: String(req.params.refundUuid) });

export class RefundController {

    // GET /api/financial/refunds (query: listRefundsSchema)
    static async list(req: Request, res: Response) {
        const { storeUuid, status, orderUuid, from, to, cursor, limit } = req.query as Record<string, any>;
        const page = await RefundService.listRefunds({ tenantUuid: tenantOf(req), storeUuid, status, orderUuid, from, to, cursor, limit });
        return res.status(200).json({ success: true, ...page });
    }

    // GET /api/financial/refunds/:refundUuid
    static async get(req: Request, res: Response) {
        const data = await RefundService.getRefund(refundOf(req)).catch((error) => { throw clientError(error); });
        return res.status(200).json({ success: true, data });
    }

    // POST /api/financial/refunds
    // Body: { orderUuid, amount?, reason }; no amount refunds all that's left.
    //
    // Money only: the order keeps its status, and stock comes back only once
    // the order's completed refunds add up to its total. A partial refund
    // returns none. data.nextAction says how the money gets to the customer.
    static async create(req: Request, res: Response) {
        const tenantUuid = tenantOf(req);
        const { orderUuid, amount, reason } = req.body;
        try {
            const refund = await RefundService.requestRefund({
                tenantUuid, orderUuid, amount, reason, requestedBy: req.user!.userUuid,
            });
            const data = await RefundService.getRefund({ tenantUuid, refundUuid: refund.uuid });
            return res.status(201).json({ success: true, data });
        } catch (error) {
            throw clientError(error);
        }
    }

    // POST /api/financial/refunds/:refundUuid/approve
    static async approve(req: Request, res: Response) {
        const refund = refundOf(req);
        try {
            await RefundService.approveRefund({ ...refund, approvedBy: req.user!.userUuid });
            return res.status(200).json({ success: true, data: await RefundService.getRefund(refund) });
        } catch (error) {
            throw clientError(error);
        }
    }

    // POST /api/financial/refunds/:refundUuid/reject
    // Body: { reason }. The requester may reject their own: that withdraws it.
    static async reject(req: Request, res: Response) {
        const refund = refundOf(req);
        try {
            await RefundService.rejectRefund({ ...refund, rejectedBy: req.user!.userUuid, reason: req.body.reason });
            return res.status(200).json({ success: true, data: await RefundService.getRefund(refund) });
        } catch (error) {
            throw clientError(error);
        }
    }
}
