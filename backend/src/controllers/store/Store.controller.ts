import type { Request, Response } from "express";
import dayjs from "dayjs";
import prisma from "../../config/prisma.ts"
import { StoreDashboardService } from "../../services/Dashboards/StoreDashboard.service.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { StoreDailyMetricsService } from "../../services/Dashboards/StoreDailyMetrics.service.ts";
import { StoreHoursService } from "../../services/store/StoreHours.service.ts";
import { TenantOnboardingService } from "../../services/tenant/TenantOnboarding.service.ts";
import { planLimitErrorResponse } from "../../services/billing/PlanLimit.service.ts";
import { StoreStatusService } from "../../services/store/StoreStatus.service.ts";
import { AppError } from "../../utils/AppError.ts";
import { clientIp } from "../../utils/clientIp.ts";

function statusChange(req: Request) {
    // Super admins may arrive without one
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    return {
        tenantUuid: req.tenant.uuid,
        storeUuid: String(req.params.storeUuid),
        changedBy: {
            userUuid: req.user!.userUuid,
            // A super admin acts without a membership row
            tenantUserUuid: req.user!.globalRole === "SUPER_ADMIN" ? null : req.tenantUser!.uuid,
        },
        ipAddress: clientIp(req),
        userAgent: req.get("user-agent") ?? "unknown",
    };
}

export class StoreController {
 
    // ─── Dashboard ──────────────────────────────────────────
 
    // GET /store/:storeUuid/dashboard
    static async getDashboard(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const tenantUuid = req.tenant!.uuid;
 
            const data = await StoreDashboardService.getDashboard(tenantUuid, storeUuid);
            return res.status(200).json({ success: true, data });
        } catch (error: any) {
            logWithContext("error", "[Store] Dashboard failed", { error: error.message });
            return res.status(500).json({ success: false, error: "DASHBOARD_FAILED" });
        }
    }
 
    // GET /store/:storeUuid/metrics/today
    static async getTodayMetrics(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const tenantUuid = req.tenant!.uuid;
 
            const data = await StoreDailyMetricsService.getToday(tenantUuid, storeUuid);
            return res.status(200).json({ success: true, data: data || { message: "No data for today yet" } });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "METRICS_FAILED" });
        }
    }
 
    // GET /store/:storeUuid/metrics/range?from=&to=
    static async getMetricsRange(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const tenantUuid = req.tenant!.uuid;
            const { from, to } = req.query;
 
            const data = await StoreDailyMetricsService.getRange(
                tenantUuid,
                storeUuid,
                from ? new Date(from as string) : dayjs().subtract(30, "day").toDate(),
                to ? new Date(to as string) : new Date()
            );
            return res.status(200).json({ success: true, data });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "METRICS_FAILED" });
        }
    }
 
    // GET /store/:storeUuid/orders/active?page=1&limit=20
    static async getActiveOrders(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
 
            const orders = await prisma.order.findMany({
                where: {
                    tenantUuid: req.tenant!.uuid,
                    storeUuid,
                    status: { in: ["PENDING", "PAID", "PREPARING", "READY"] },
                },
                select: {
                    uuid: true,
                    orderNumber: true,
                    status: true,
                    totalAmount: true,
                    customerName: true,
                    customerNotes: true,
                    orderType: true,
                    createdAt: true,
                },
                orderBy: { createdAt: "asc" },
                take: 50,
            });
 
            return res.status(200).json({ success: true, data: orders });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // ─── Store Hours ────────────────────────────────────────
 
    // GET /store/:storeUuid/hours
    static async getHours(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const hours = await StoreHoursService.getHours(storeUuid);
            return res.status(200).json({ success: true, data: hours });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // PUT /store/:storeUuid/hours
    static async setHours(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const { dayOfWeek, openTime, closeTime, isClosed, is24Hours } = req.body;
 
            if (!dayOfWeek) {
                return res.status(400).json({ success: false, error: "DAY_OF_WEEK_REQUIRED" });
            }
 
            const hours = await StoreHoursService.setHours(req.tenant!.uuid, storeUuid, {
                dayOfWeek, openTime, closeTime, isClosed, is24Hours,
            });
 
            return res.status(200).json({ success: true, data: hours });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "SET_HOURS_FAILED" });
        }
    }
 
    // PUT /store/:storeUuid/hours/bulk
    static async setBulkHours(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const { schedule } = req.body;
 
            if (!schedule || !Array.isArray(schedule)) {
                return res.status(400).json({ success: false, error: "SCHEDULE_ARRAY_REQUIRED" });
            }
 
            const results = await StoreHoursService.setBulkHours(
                req.tenant!.uuid,
                storeUuid,
                schedule
            );
            return res.status(200).json({ success: true, data: results });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "SET_HOURS_FAILED" });
        }
    }
 
    // GET /store/:storeUuid/hours/status
    static async getOpenStatus(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const isOpen = await StoreHoursService.isStoreOpen(storeUuid);
            return res.status(200).json({ success: true, data: { storeUuid, isOpen } });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "CHECK_FAILED" });
        }
    }
 
    // ─── Exceptions (holidays, special hours) ───────────────
 
    // GET /store/:storeUuid/hours/exceptions
    static async getExceptions(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const exceptions = await StoreHoursService.getExceptions(storeUuid);
            return res.status(200).json({ success: true, data: exceptions });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // POST /store/:storeUuid/hours/exceptions
    static async addException(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const { exceptionDate, reason, isClosed, openTime, closeTime } = req.body;
 
            if (!exceptionDate || !reason) {
                return res.status(400).json({ success: false, error: "DATE_AND_REASON_REQUIRED" });
            }
 
            const exception = await StoreHoursService.addException(req.tenant!.uuid, storeUuid, {
                exceptionDate: new Date(exceptionDate),
                reason, isClosed: isClosed ?? true, openTime, closeTime,
                createdBy: req.user?.userUuid,
            });
 
            return res.status(201).json({ success: true, data: exception });
        } catch (error: any) {
            // One exception per store per date
            if (error.code === "P2002") {
                return res.status(409).json({ success: false, error: "EXCEPTION_ALREADY_EXISTS" });
            }
            return res.status(500).json({ success: false, error: "ADD_EXCEPTION_FAILED" });
        }
    }
 
    // DELETE /store/:storeUuid/hours/exceptions/:exceptionUuid
    static async removeException(req: Request, res: Response) {
        try {
            const { storeUuid, exceptionUuid } = req.params;
            const removed = await StoreHoursService.removeException(req.tenant!.uuid, storeUuid, exceptionUuid);
            if (!removed) {
                return res.status(404).json({ success: false, error: "EXCEPTION_NOT_FOUND" });
            }
            return res.status(200).json({ success: true, message: "Exception removed" });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "REMOVE_FAILED" });
        }
    }
 
    // ─── Store Info ─────────────────────────────────────────
 
    // GET /store/:storeUuid
    static async getStore(req: Request, res: Response) {
        try {
            const { storeUuid } = req.params;
            const tenantUuid = req.tenant!.uuid;
 
            const store = await prisma.store.findFirst({
                where: { uuid: storeUuid, tenantUuid },
            });
 
            if (!store) {
                return res.status(404).json({ success: false, error: "STORE_NOT_FOUND" });
            }
 
            const isOpen = await StoreHoursService.isStoreOpen(storeUuid);
 
            return res.status(200).json({
                success: true,
                data: {
                    ...store,
                    // Decimals would go out as strings
                    taxRate: store.taxRate.toNumber(),
                    serviceChargeRate: store.serviceChargeRate.toNumber(),
                    isOpen,
                },
            });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // PATCH /store/:storeUuid/pricing
    // Body (storePricingSchema): { taxRate?, serviceChargeRate? }, in percent
    static async updatePricing(req: Request, res: Response) {
        // Super admins may arrive without one
        if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");

        const { taxRate, serviceChargeRate } = req.body;
        const data = await TenantOnboardingService.updatePricing({
            tenantUuid: req.tenant.uuid,
            storeUuid: String(req.params.storeUuid),
            taxRate,
            serviceChargeRate,
            updatedBy: {
                userUuid: req.user!.userUuid,
                // A super admin acts without a membership row
                tenantUserUuid: req.user!.globalRole === "SUPER_ADMIN" ? null : req.tenantUser!.uuid,
            },
            ipAddress: clientIp(req),
            userAgent: req.get("user-agent") ?? "unknown",
        });
        return res.status(200).json({ success: true, data });
    }

    // POST /store/:storeUuid/deactivate
    // Body: { reason }. 409 STORE_HAS_OPEN_WORK, with counts in details, while
    // a drawer, an order or a time entry is open.
    static async deactivate(req: Request, res: Response) {
        const data = await StoreStatusService.deactivate({ ...statusChange(req), reason: req.body.reason });
        return res.status(200).json({ success: true, data });
    }

    // POST /store/:storeUuid/reactivate
    static async reactivate(req: Request, res: Response) {
        try {
            const data = await StoreStatusService.reactivate(statusChange(req));
            return res.status(200).json({ success: true, data });
        } catch (error: unknown) {
            const answered = planLimitErrorResponse(res, error);
            if (!answered) throw error;
            return answered;
        }
    }

    // GET /store (all of the tenant's stores; isActive is false for closed ones)
    static async listStores(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
 
            const stores = await prisma.store.findMany({
                where: { tenantUuid },
                orderBy: { name: "asc" },
            });
 
            return res.status(200).json({
                success: true,
                data: stores.map((store) => ({ ...store, isActive: StoreStatusService.isActive(store) })),
            });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
}