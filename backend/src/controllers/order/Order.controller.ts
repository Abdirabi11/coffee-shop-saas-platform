import type { Request, Response } from "express";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { OrderCommandService } from "../../services/order/OrderCommand.service.ts";
import { OrderCancellationService } from "../../services/order/OrderCancellation.service.ts";
import { OrderModificationService } from "../../services/order/OrderModification.service.ts";
import { OrderQueryService } from "../../services/order/OrderQuery.service.ts";
import { OrderStatusService } from "../../services/order/OrderStatus.service.ts";
import { OrderValidationService } from "../../services/order/OrderValidation.service.ts";
import { KitchenTicketService } from "../../services/realtime/KitchenTicket.service.ts";
import { AppError } from "../../utils/AppError.ts";
import { createOrderSchema, orderItemSchema } from "../../validators/order.validator.ts";

// Baristas and kitchen staff move orders forward but don't cancel them
const CAN_CANCEL = new Set(["CASHIER", "SHIFT_SUPERVISOR", "MANAGER", "ADMIN", "TENANT_ADMIN", "SUPER_ADMIN"]);

export class OrderController {
  //POST /api/orders
  //Create new order
  static async create(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      console.log("ORDER BODY:", JSON.stringify(req.body));
      console.log("ORDER USER:", JSON.stringify(req.user));

      const tenantUuid = req.tenant!.uuid;
      const storeUuid = req.body.storeUuid;  

      let tenantUserUuid = req.tenantUser?.uuid;

      if (!tenantUserUuid) {
        const tenantUser = await prisma.tenantUser.findFirst({
          where: {
            userUuid: req.user!.userUuid,
            tenantUuid,
            isActive: true,
          },
          select: { uuid: true },
        });
        if (!tenantUser) {
          return res.status(403).json({
            error: "FORBIDDEN",
            message: "User is not linked to this tenant",
          });
        }
        tenantUserUuid = tenantUser.uuid;
      }
  
      // Validate input
      const validationResult = createOrderSchema.safeParse(req.body);
      if (!validationResult.success) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Invalid order data",
          details: validationResult.error.issues.map((e) => ({
            field: e.path.join("."),
            message: e.message,
          })),
        });
      };

      const input = validationResult.data;
  
      // Pre-validate order
      const validation = await OrderValidationService.validateOrderCreation({
        tenantUuid,
        storeUuid,
        tenantUserUuid,
        items: input.items,
      });
    
      if (!validation.valid) {
        return res.status(400).json({
          error: "ORDER_VALIDATION_FAILED",
          message: "Order validation failed",
          errors: validation.errors,
        });
      };

      // Create order
      const order = await OrderCommandService.createOrder({
        tenantUuid,
        storeUuid,
        tenantUserUuid,
        orderType: input.orderType,
        tableNumber: input.tableNumber,
        deliveryAddress: input.deliveryAddress,
        customerNotes: input.customerNotes,
        promoCode: input.promoCode,
        items: input.items,
        idempotencyKey: req.headers["idempotency-key"] as string,
      });

      logWithContext("info", "[Order] Order created", {
        traceId,
        orderUuid: order.uuid,
        orderNumber: order.orderNumber,
      });

      MetricsService.increment("order.created", 1, {
        tenantUuid,
        storeUuid,
        orderType: order.orderType,
      });

      return res.status(201).json({
        success: true,
        order,
      });
    } catch (error: any) {
      logWithContext("error", "[Order] Failed to create order", {
        traceId,
        error: error.message,
        stack: error.stack,
      });
  
      MetricsService.increment("order.create.error", 1);
  
      // Handle specific errors
      if (error.message.includes("STORE_CLOSED")) {
        return res.status(400).json({
          error: "STORE_CLOSED",
          message: "Store is currently closed",
        });
      };
  
      if (error.message.includes("OUT_OF_STOCK")) {
        return res.status(409).json({
          error: "OUT_OF_STOCK",
          message: error.message,
        });
      };

      if (error.message === "IDEMPOTENCY_KEY_MISMATCH") {
        return res.status(400).json({
          error: "IDEMPOTENCY_KEY_MISMATCH",
          message: "Idempotency-Key was already used for a different order request",
        });
      };

      if (error.message.startsWith("INVALID_MODIFIERS")) {
        return res.status(400).json({
          error: "INVALID_MODIFIERS",
          message: error.message.replace(/^INVALID_MODIFIERS: /, ""),
        });
      };
  
      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to create order",
      });
    }
  }

  //GET /api/orders
  //List orders with filters
  static async list(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
  
    try {
      const tenantUuid = req.tenant!.uuid;
      const storeUuid = req.query.storeUuid as string;
      const tenantUserUuid = req.tenantUser!.uuid;
      // Only staff of the requested store (or tenant admins) see everyone's
      // orders; everyone else, staff included, sees just their own
      const isStaff = req.access?.staff === true;

      const filters: any = {
        tenantUuid,
        ...(storeUuid && { storeUuid }),
        ...(!isStaff && { tenantUserUuid }),
        status: req.query.status as string,
        paymentStatus: req.query.paymentStatus as string,
        orderType: req.query.orderType as string,
        search: req.query.search as string,
      };

      // Date range
      if (req.query.startDate) {
        filters.startDate = new Date(req.query.startDate as string);
      }
      if (req.query.endDate) {
        filters.endDate = new Date(req.query.endDate as string);
      }

      // Pagination
      const pagination = {
        page: parseInt(req.query.page as string) || 1,
        limit: Math.min(parseInt(req.query.limit as string) || 20, 100),
      };

      const result = await OrderQueryService.list({
        ...filters,
        pagination,
      });

      return res.status(200).json({
        success: true,
        ...result,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to list orders", {
        traceId,
        error: error.message,
      });

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to retrieve orders",
      });
    }
  }

  //GET /api/orders/:orderUuid
  //Get single order
  static async getOne(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
      
    try {
      const tenantUuid = req.tenant!.uuid;
      const { orderUuid } = req.params;
      const tenantUserUuid = req.tenantUser!.uuid;
      const order = await OrderQueryService.getByUuid({
        tenantUuid,
        orderUuid,
        includeHistory: true,
      });

      // Check access
      // authorizeOrder already enforces this; kept as a second line of defence
      if (!req.access?.staff && order.tenantUserUuid !== tenantUserUuid) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "You don't have access to this order",
        });
      }

      return res.status(200).json({
        success: true,
        order,
      });
    } catch (error: any) {
      logWithContext("error", "[Order] Failed to get order", {
        traceId,
        error: error.message,
      });

      if (error.message === "ORDER_NOT_FOUND") {
        return res.status(404).json({
          error: "ORDER_NOT_FOUND",
          message: "Order not found",
        });
      };

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to retrieve order",
      });
    }
  }

  //PATCH /api/orders/:orderUuid/status
  //Update order status. Answers with the kitchen ticket, not the order row:
  //baristas call this, and the row has the customer's phone, address and prices
  static async updateStatus(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    const tenantUuid = req.tenant?.uuid;
    // Only a super admin gets here without one
    if (!tenantUuid) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to specify the tenant");

    const { orderUuid } = req.params;
    const { status, reason, notes } = req.body;

    if (status === "CANCELLED" && !req.access?.roles.some((role) => CAN_CANCEL.has(role))) {
      throw new AppError(403, "INSUFFICIENT_ROLE", "Your role cannot cancel orders");
    }

    let changed = true;
    try {
      await OrderStatusService.transition(orderUuid, status, {
        tenantUuid,
        changedBy: req.user!.userUuid,
        reason,
        notes,
      });
    } catch (error: any) {
      const message: string = error.message ?? "";
      if (message === "ORDER_NOT_FOUND") {
        throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");
      }
      if (message.includes("CANNOT_CANCEL_PAID_ORDER_HERE")) {
        throw new AppError(409, "USE_CANCEL_ENDPOINT", "Paid orders must be cancelled via POST /orders/:orderUuid/cancel so the refund is issued");
      }
      if (!message.includes("Invalid transition")) {
        logWithContext("error", "[Order] Failed to update status", { traceId, orderUuid, error: message });
        throw error;
      }
      changed = false;
    }

    const ticket = await KitchenTicketService.forOrder(tenantUuid, orderUuid);
    if (!ticket) throw new AppError(404, "ORDER_NOT_FOUND", "Order not found");

    // Refused under the row lock, so of two concurrent taps the second lands
    // here too. Already in the requested status is a repeat, not a conflict.
    if (!changed && ticket.status !== status) {
      throw new AppError(409, "INVALID_STATUS_TRANSITION", `Order is ${ticket.status} and cannot move to ${status}`);
    }

    if (changed) {
      logWithContext("info", "[Order] Status updated", { traceId, orderUuid, newStatus: status });
      MetricsService.increment("order.status.updated", 1, { status });
    }

    return res.status(200).json({ success: true, order: ticket });
  }

  //POST /api/orders/:orderUuid/cancel
  //Cancel order
  static async cancel(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const { orderUuid } = req.params;
      const { reason } = req.body;
      const cancelledBy = req.user!.userUuid;
      if (!reason) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Cancellation reason is required",
        });
      };

      let tenantUserUuid = req.tenantUser?.uuid;
      if (!tenantUserUuid) {
        const tenantUser = await prisma.tenantUser.findFirst({
          where: { userUuid: req.user!.userUuid, tenantUuid, isActive: true },
          select: { uuid: true },
        });
        tenantUserUuid = tenantUser?.uuid;
      };

      // Get order
      const order = await OrderQueryService.getByUuid({
        tenantUuid,
        orderUuid,
      });

      // Check permissions (authorizeOrder already enforces this too)
      if (!req.access?.staff && order.tenantUserUuid !== tenantUserUuid) {
        return res.status(403).json({
          error: "FORBIDDEN",
          message: "You don't have permission to cancel this order",
        });
      }

      // Paid vs unpaid is decided under the order's row lock (a paid order
      // gets a refund request); deciding here would race payment confirmation
      const cancelled = await OrderCancellationService.cancel({
        tenantUuid,
        orderUuid,
        reason,
        cancelledBy,
      });

      logWithContext("info", "[Order] Order cancelled", {
        traceId,
        orderUuid,
        reason,
      });

      MetricsService.increment("order.cancelled", 1, {
        isPaid: String(cancelled.refundRequested),
      });

      return res.status(200).json({
        success: true,
        message: cancelled.refundRequested
          ? "Order cancelled; refund requested"
          : "Order cancelled successfully",
        refundRequested: cancelled.refundRequested,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to cancel order", {
        traceId,
        error: error.message,
      });

      if (error.message.includes("CANNOT_CANCEL") || error.message.includes("NOT_CANCELLABLE")) {
        return res.status(400).json({
          error: "CANNOT_CANCEL_ORDER",
          message: error.message,
        });
      }

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to cancel order",
      });
    }
  }

  // Shared error mapping for the item add/remove endpoints
  private static modificationError(res: Response, error: any, fallback: string) {
    const message: string = error.message ?? "";

    if (message === "ORDER_NOT_FOUND" || message === "ORDER_ITEM_NOT_FOUND") {
      return res.status(404).json({ error: message, message: "Order or item not found" });
    }
    if (message === "CANNOT_MODIFY_PAID_ORDER") {
      return res.status(409).json({
        error: "CANNOT_MODIFY_ORDER",
        message: "The order is paid or payment has started; it can no longer be changed",
      });
    }
    if (message.startsWith("ORDER_NOT_MODIFIABLE")) {
      return res.status(409).json({ error: "CANNOT_MODIFY_ORDER", message: "The order can no longer be changed" });
    }
    if (message === "CANNOT_REMOVE_LAST_ITEM") {
      return res.status(400).json({
        error: "CANNOT_REMOVE_ITEM",
        message: "Cannot remove the last item from order",
      });
    }
    if (message.includes("OUT_OF_STOCK")) {
      return res.status(409).json({ error: "OUT_OF_STOCK", message });
    }
    if (message.startsWith("ORDER_VALIDATION_FAILED")) {
      return res.status(400).json({
        error: "ORDER_VALIDATION_FAILED",
        message: message.replace(/^ORDER_VALIDATION_FAILED: /, ""),
      });
    }
    if (message.startsWith("INVALID_MODIFIERS")) {
      return res.status(400).json({
        error: "INVALID_MODIFIERS",
        message: message.replace(/^INVALID_MODIFIERS: /, ""),
      });
    }
    if (message === "INVALID_QUANTITY" || message.startsWith("Product not found")) {
      return res.status(400).json({ error: "INVALID_ITEM", message });
    }

    return res.status(500).json({
      error: "INTERNAL_SERVER_ERROR",
      message: fallback,
    });
  }

  //POST /api/orders/:orderUuid/items
  //Add item to order
  static async addItem(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const { orderUuid } = req.params;

      const parsed = orderItemSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "Invalid item",
          details: parsed.error.issues.map((e) => ({
            field: e.path.join("."),
            message: e.message,
          })),
        });
      }

      const order = await OrderModificationService.addItem({
        tenantUuid,
        orderUuid,
        ...parsed.data,
      });

      return res.status(200).json({
        success: true,
        order,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to add item", {
        traceId,
        error: error.message,
      });

      return OrderController.modificationError(res, error, "Failed to add item to order");
    }
  }
  //DELETE /api/orders/:orderUuid/items/:itemUuid
  //Remove item from order
  static async removeItem(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const { orderUuid, itemUuid } = req.params;

      const order = await OrderModificationService.removeItem({
        tenantUuid,
        orderUuid,
        orderItemUuid: itemUuid,
      });

      return res.status(200).json({
        success: true,
        order,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to remove item", {
        traceId,
        error: error.message,
      });

      return OrderController.modificationError(res, error, "Failed to remove item");
    }
  }

  //GET /api/orders/stats
  //Get order statistics
  static async getStats(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const storeUuid = req.query.storeUuid as string;

      const startDate = req.query.startDate
        ? new Date(req.query.startDate as string)
        : undefined;
      const endDate = req.query.endDate
        ? new Date(req.query.endDate as string)
        : undefined;

      const stats = await OrderQueryService.getStats({
        tenantUuid,
        storeUuid,
        startDate,
        endDate,
      });

      return res.status(200).json({
        success: true,
        stats,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to get stats", {
        traceId,
        error: error.message,
      });

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to retrieve statistics",
      });
    }
  }

  //GET /api/orders/active
  //Get active orders for kitchen display
  static async getActive(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const storeUuid = (req.query?.storeUuid as string) || undefined;

      if (!storeUuid) {
        return res.status(400).json({
          error: "VALIDATION_ERROR",
          message: "storeUuid query parameter is required",
        });
        }

      const orders = await OrderQueryService.getActiveOrders({
        tenantUuid,
        storeUuid,
      });

      return res.status(200).json({
        success: true,
        orders,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to get active orders", {
        traceId,
        error: error.message,
      });

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to retrieve active orders",
      });
    }
  }

  //GET /api/orders/:orderUuid/timeline
  //Get order timeline
  static async getTimeline(req: Request, res: Response) {
    const traceId = req.headers["x-trace-id"] as string || `order_${Date.now()}`;
    
    try {
      const tenantUuid = req.tenant!.uuid;
      const { orderUuid } = req.params;

      const timeline = await OrderQueryService.getTimeline({
        tenantUuid,
        orderUuid,
      });

      return res.status(200).json({
        success: true,
        timeline,
      });

    } catch (error: any) {
      logWithContext("error", "[Order] Failed to get timeline", {
        traceId,
        error: error.message,
      });

      return res.status(500).json({
        error: "INTERNAL_SERVER_ERROR",
        message: "Failed to retrieve order timeline",
      });
    }
  }
}

// if (await FeatureFlagService.canUseOfflineOrders(tenantUuid)) {
//   // Allow offline order sync
// }