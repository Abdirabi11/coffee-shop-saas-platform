import type { Prisma, StoreStatus } from "@prisma/client";
import prisma from "../../config/prisma.ts";
import { EventBus } from "../../events/eventBus.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { AppError } from "../../utils/AppError.ts";
import { PlanLimitService } from "../billing/PlanLimit.service.ts";
import { MenuCacheService } from "../menu/menuCache.service.ts";

type Client = Prisma.TransactionClient | typeof prisma;

type StatusChange = {
    tenantUuid: string;
    storeUuid: string;
    changedBy: { userUuid: string; tenantUserUuid: string | null };
    ipAddress: string;
    userAgent: string;
};

// Whether a store may do business: new orders, offline order sync, clock-ins,
// PIN logins, opening cash drawers. A store is operational when it is active,
// its status is ACTIVE and it isn't deleted, and its tenant is ACTIVE.
// Viewing and managing the store (reports, settings) is unaffected.
export class StoreStatusService {

    // The store's own part of that, whatever its tenant's status
    static isActive(store: { active: boolean; status: StoreStatus; deletedAt: Date | null }): boolean {
        return store.active && store.status === "ACTIVE" && !store.deletedAt;
    }

    static async isOperational(storeUuid: string, client: Client = prisma): Promise<boolean> {
        const store = await client.store.findUnique({
            where: { uuid: storeUuid },
            select: { active: true, status: true, deletedAt: true, tenant: { select: { status: true } } },
        });
        return !!store && this.isActive(store) && store.tenant.status === "ACTIVE";
    }

    // Throws STORE_INACTIVE unless the store is operational
    static async assertOperational(storeUuid: string, client: Client = prisma) {
        if (!(await this.isOperational(storeUuid, client))) {
            throw new Error("STORE_INACTIVE");
        }
    }

    // When a store that is closed now was deactivated. Null if it is open, or
    // not trading for another reason (suspended, or its tenant is).
    static async closedSince(tenantUuid: string, storeUuid: string): Promise<Date | null> {
        if (!tenantUuid || !storeUuid) return null;
        const store = await prisma.store.findFirst({
            where: { uuid: storeUuid, tenantUuid, status: "INACTIVE", deletedAt: null, tenant: { status: "ACTIVE" } },
            select: { uuid: true },
        });
        if (!store) return null;
        const last = await prisma.auditLog.findFirst({
            where: { tenantUuid, storeUuid, action: { in: ["STORE_DEACTIVATED", "STORE_REACTIVATED"] } },
            orderBy: { createdAt: "desc" },
            select: { action: true, createdAt: true },
        });
        return last?.action === "STORE_DEACTIVATED" ? last.createdAt : null;
    }

    static async belongsToTenant(storeUuid: string, tenantUuid: string): Promise<boolean> {
        if (!storeUuid || !tenantUuid) return false;
        return (await prisma.store.count({ where: { uuid: storeUuid, tenantUuid } })) > 0;
    }

    // Closes a store for business. Refused while work is open there: once
    // closed, nobody could finish the orders, count the drawer or clock out
    // as usual. There is no way to force it.
    static async deactivate(input: StatusChange & { reason: string }) {
        await prisma.$transaction(async (tx) => {
            // Held by CashDrawerService.openDrawer while it checks the store
            // is operational, so a drawer can't open behind this check
            await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cash-drawer-open:${input.storeUuid}`}))`;
            // Waits for orders and clock-ins being inserted (their foreign key
            // holds the row), so the counts below include them
            const store = await this.lockStore(tx, input);
            if (!this.isActive(store)) {
                throw new AppError(409, "STORE_ALREADY_INACTIVE", "This store is already inactive");
            }

            const here = { tenantUuid: input.tenantUuid, storeUuid: input.storeUuid };
            const open = {
                openDrawers: await tx.cashDrawer.count({ where: { ...here, status: "OPEN" } }),
                activeOrders: await tx.order.count({ where: { ...here, status: { in: ["PENDING", "PAID", "PREPARING", "READY"] } } }),
                openTimeEntries: await tx.timeEntry.count({ where: { ...here, clockOutAt: null } }),
            };
            if (Object.values(open).some((count) => count > 0)) {
                throw new AppError(409, "STORE_HAS_OPEN_WORK", "Close drawers, finish orders and clock everyone out first", open);
            }

            await this.write(tx, store, { active: false, status: "INACTIVE" }, "STORE_DEACTIVATED", input, input.reason);
        });
        return this.announce(input);
    }

    // Opens a deactivated store again, if the plan has room for it
    static async reactivate(input: StatusChange) {
        await prisma.$transaction(async (tx) => {
            // Subscription lock before the store's, the order creating a store takes them in
            const { active } = await this.findStore(tx, input);
            // A store that is still `active` already counts against the limit
            await PlanLimitService.assertCanAdd(tx, input.tenantUuid, "maxStores", { count: active ? 0 : 1 });

            const store = await this.lockStore(tx, input);
            if (this.isActive(store)) {
                throw new AppError(409, "STORE_ALREADY_ACTIVE", "This store is already active");
            }
            // Suspended, closed or under maintenance: not ended by this
            if (store.status !== "INACTIVE" && store.status !== "ACTIVE") {
                throw new AppError(409, "STORE_NOT_REACTIVATABLE", `A store that is ${store.status} can't be reactivated here`);
            }

            await this.write(tx, store, { active: true, status: "ACTIVE" }, "STORE_REACTIVATED", input);
        });
        return this.announce(input);
    }

    private static async findStore(tx: Prisma.TransactionClient, { storeUuid, tenantUuid }: StatusChange) {
        if (!storeUuid || !tenantUuid) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
        const store = await tx.store.findFirst({
            where: { uuid: storeUuid, tenantUuid, deletedAt: null },
            select: { uuid: true, name: true, active: true, status: true, deletedAt: true },
        });
        if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
        return store;
    }

    private static async lockStore(tx: Prisma.TransactionClient, input: StatusChange) {
        await tx.$queryRaw`SELECT 1 FROM "Store" WHERE "uuid" = ${input.storeUuid} AND "tenantUuid" = ${input.tenantUuid} FOR UPDATE`;
        return this.findStore(tx, input);
    }

    private static async write(
        tx: Prisma.TransactionClient,
        store: { uuid: string; name: string; active: boolean; status: StoreStatus },
        to: { active: boolean; status: StoreStatus },
        action: string,
        input: StatusChange,
        reason?: string,
    ) {
        await tx.store.update({ where: { uuid: store.uuid, tenantUuid: input.tenantUuid }, data: to });
        await tx.auditLog.create({
            data: {
                tenantUuid: input.tenantUuid,
                storeUuid: store.uuid,
                actorUuid: input.changedBy.tenantUserUuid,
                userUuid: input.changedBy.userUuid,
                performedBy: input.changedBy.userUuid,
                action,
                category: "CONFIGURATION",
                entityType: "STORE",
                entityUuid: store.uuid,
                targetType: "STORE",
                targetUuid: store.uuid,
                targetName: store.name,
                changesBefore: { active: store.active, status: store.status },
                changesAfter: to,
                ...(reason && { metadata: { reason } }),
                ipAddress: input.ipAddress,
                userAgent: input.userAgent,
            },
        });
    }

    // After the commit: live dashboards of a closed store are cut off
    // (DashboardSocket), and the public menu follows
    private static async announce({ tenantUuid, storeUuid, changedBy }: StatusChange) {
        const operational = await this.isOperational(storeUuid);
        await EventBus.emit("STORE_STATUS_CHANGED", { storeUuid, tenantUuid, operational });
        await MenuCacheService.invalidate({
            tenantUuid, storeUuid, reason: "AVAILABILITY_CHANGE", triggeredBy: changedBy.userUuid,
        }).catch((error: Error) => {
            // The cache expires on its own; the status is saved
            logWithContext("warn", "[StoreStatus] Menu cache invalidation failed", { storeUuid, error: error.message });
        });
        logWithContext("info", "[StoreStatus] Changed", { storeUuid, operational });
        return { storeUuid, operational };
    }
}
