import { AppError } from "../../utils/AppError.ts";
import dayjs from "dayjs";
import { TaskStatus } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { TimeEntryService, type Within } from "./TimeEntry.service.ts";
import { StoreStatusService } from "../store/StoreStatus.service.ts";
import { IdempotencyService } from "../order/Idempotency.service.ts";
import { isWithinOfflineWindow, offlineActionSchema, type OfflineAction } from "../../validators/sync.validator.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";

const COIN_VALUES_CENTS = { pennies: 1, nickels: 5, dimes: 10, quarters: 25 } as const;
const BILL_VALUES_CENTS = { ones: 100, fives: 500, tens: 1000, twenties: 2000, fifties: 5000, hundreds: 10000 } as const;

const ACTION_ROUTE = "OFFLINE_ACTION";
const ACTION_KEY_HOURS = 7 * 24;
const CLOCK_ACTIONS = new Set(["CLOCK_IN", "CLOCK_OUT", "BREAK_START", "BREAK_END"]);

type SyncOutcome = { conflict: boolean; reason?: string; synced?: boolean; acceptedOnline?: boolean };
type ActionResult = {
    clientActionUuid?: string;
    type?: string;
    timestamp?: string;
    status: "synced" | "conflict" | "error";
    data?: SyncOutcome;
    error?: string;
    message?: string;
};
// userUuid is whoever did it (resolveActor), not whoever syncs it
type ActionInput = { tenantUuid: string; userUuid: string; storeUuid: string; action: OfflineAction; within: Within };

interface OfflineData {
    userProfile?: any;
    permissions?: any;
    shifts?: any[];
    activeStaff?: any[];
    cashDrawer?: any;
    menuItems?: any[];
    announcements?: any[];
    tasks?: any[];
}

export class OfflineSyncService {

    // Who did a thing recorded offline. A shared till syncs everyone's work
    // with whoever is unlocked now, so a POS token may name a colleague
    // assigned to its store. Any other login speaks only for itself.
    static async resolveActor(input: {
        tenantUuid: string;
        userUuid: string;        // who is syncing
        posStoreUuid?: string;   // the POS token's store; undefined for a normal login
        storeUuid: string;       // where the thing happened
        actorUserUuid?: string;  // who the entry names
    }): Promise<string> {
        const { actorUserUuid, posStoreUuid } = input;
        const notAllowed = () => new AppError(403, "ACTOR_NOT_ALLOWED", "That person can't be named for this entry");
        if (!actorUserUuid || actorUserUuid === input.userUuid) return input.userUuid;
        if (!posStoreUuid || posStoreUuid !== input.storeUuid) throw notAllowed();

        const assignment = await prisma.userStore.findFirst({
            where: { userUuid: actorUserUuid, storeUuid: posStoreUuid, tenantUuid: input.tenantUuid, isActive: true },
            select: { uuid: true },
        });
        if (!assignment) throw notAllowed();
        return actorUserUuid;
    }

    //Prepare offline data package for staff member
    static async prepareOfflinePackage(input: {
        tenantUuid: string;
        userUuid: string;
        storeUuid: string;
    }): Promise<OfflineData> {
        try {
            await this.assertStoreAccess(input);

            const [
                userProfile,
                permissions,
                shifts,
                activeStaff,
                cashDrawer,
                menuItems,
                announcements,
                tasks,
            ] = await Promise.all([
                // User profile
                this.getUserProfile(input.userUuid),
                
                // Permissions for this store
                this.getUserPermissions(input.userUuid, input.storeUuid),
                
                // Today's shifts
                this.getTodayShifts(input.storeUuid),
                
                // Active staff list
                this.getActiveStaff(input.storeUuid),
                
                // Cash drawer if open
                this.getActiveCashDrawer(input.userUuid, input.storeUuid),
                
                // Menu items (simplified)
                this.getMenuItems(input.tenantUuid, input.storeUuid),
                
                // Announcements
                this.getAnnouncements(input.userUuid, input.storeUuid),
                
                // Tasks
                this.getUserTasks(input.userUuid, input.storeUuid),
            ]);

            const packageData = {
                userProfile,
                permissions,
                shifts,
                activeStaff,
                cashDrawer,
                menuItems,
                announcements,
                tasks,
                syncedAt: new Date().toISOString(),
            };

            logWithContext("info", "[OfflineSync] Package prepared", {
                userUuid: input.userUuid,
                storeUuid: input.storeUuid,
                dataSize: JSON.stringify(packageData).length,
            });

            MetricsService.increment("offline_sync.package_created", 1);

            return packageData;

        } catch (error: any) {
            logWithContext("error", "[OfflineSync] Failed to prepare package", {
                error: error.message,
            });
            throw error;
        }
    }

    // Sync offline actions when back online. Each is recorded with its result
    // in one transaction, so sending it again (same clientActionUuid) returns
    // that result and does nothing.
    static async syncOfflineActions(input: {
        tenantUuid: string;
        userUuid: string;       // who is syncing
        storeUuid: string;
        posStoreUuid?: string;  // the POS token's store; undefined for a normal login
        actions: unknown[];
        ipAddress: string;
        userAgent: string;
    }) {
        const results = {
            total: input.actions.length,
            synced: 0,
            conflicts: 0,
            errors: 0,
            details: [] as ActionResult[],
        };

        // tenantUuid comes from req.tenant and storeUuid must belong to it;
        // reject the whole batch before touching anything.
        await this.assertStoreAccess(input);

        const actions: OfflineAction[] = [];
        for (const sent of input.actions) {
            const parsed = offlineActionSchema.safeParse(sent);
            if (parsed.success) {
                actions.push(parsed.data);
                continue;
            }
            // Echoed as sent, so the device can tell which action it was
            const echo = (sent ?? {}) as Record<string, unknown>;
            const text = (value: unknown) => (typeof value === "string" ? value : undefined);
            results.errors++;
            results.details.push({
                clientActionUuid: text(echo.clientActionUuid),
                type: text(echo.type),
                timestamp: text(echo.timestamp),
                status: "error",
                error: "INVALID_ACTION",
                message: parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("; "),
            });
        }
        actions.sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));

        // People whose clock action failed on our side. Their later ones wait
        // for the retry: a clock-out without its clock-in would be recorded
        // as a conflict for good.
        const waiting = new Set<string>();

        for (const action of actions) {
            const actor = action.actorUserUuid ?? input.userUuid;
            const isClock = CLOCK_ACTIONS.has(action.type);
            const echo = { clientActionUuid: action.clientActionUuid, type: action.type, timestamp: action.timestamp };
            try {
                if (isClock && waiting.has(actor)) throw new Error("PREVIOUS_ACTION_FAILED");

                const result = await this.syncOnce({ ...input, action });
                if (result.conflict) results.conflicts++;
                else results.synced++;
                results.details.push({ ...echo, status: result.conflict ? "conflict" : "synced", data: result });
            } catch (error: any) {
                const code = this.errorCode(error);
                if (isClock && code === "SYNC_FAILED") waiting.add(actor);
                results.errors++;
                results.details.push({ ...echo, status: "error", error: code });

                logWithContext("error", "[OfflineSync] Action sync failed", {
                    type: action.type,
                    error: error.message,
                });
            }
        }

        const { details: _details, ...counts } = results;
        logWithContext("info", "[OfflineSync] Sync completed", counts);

        MetricsService.increment("offline_sync.completed", 1);
        MetricsService.gauge("offline_sync.conflicts", results.conflicts);

        return results;
    }

    // Our own codes go to the device; anything else (a database error) doesn't
    private static errorCode(error: any): string {
        if (error instanceof AppError) return error.code;
        return /^[A-Z][A-Z0-9_]*$/.test(error?.message) ? error.message : "SYNC_FAILED";
    }

    private static async syncOnce(input: {
        tenantUuid: string;
        userUuid: string;
        storeUuid: string;
        posStoreUuid?: string;
        action: OfflineAction;
        ipAddress: string;
        userAgent: string;
    }): Promise<SyncOutcome> {
        const { tenantUuid, storeUuid, action } = input;
        const { clientActionUuid: key, type, timestamp, data } = action;
        const actorUserUuid = action.actorUserUuid ?? input.userUuid;
        // Not who syncs it: a colleague may be unlocked by the time a till retries
        const requestHash = IdempotencyService.hashRequest({ storeUuid, actorUserUuid, type, timestamp, data });
        const replay = async () => {
            const stored = await IdempotencyService.check(tenantUuid, key, ACTION_ROUTE, requestHash);
            return stored && (JSON.parse(stored.response) as SyncOutcome);
        };

        const done = await replay();
        if (done) return done;

        const userUuid = await this.resolveActor({ ...input, actorUserUuid });
        const afterCommit: Within["afterCommit"] = [];
        try {
            const result = await prisma.$transaction(async (tx) => {
                await IdempotencyService.claim(tx, tenantUuid, key, ACTION_ROUTE, requestHash, ACTION_KEY_HOURS);
                const result = await this.syncAction({ tenantUuid, userUuid, storeUuid, action, within: { tx, afterCommit } });
                if (userUuid !== input.userUuid) {
                    await tx.auditLog.create({
                        data: {
                            tenantUuid,
                            storeUuid,
                            performedBy: userUuid,
                            action: "OFFLINE_ACTION_SYNCED",
                            category: "DATA_MODIFICATION",
                            entityType: "OFFLINE_ACTION",
                            entityUuid: key,
                            targetType: "USER",
                            targetUuid: userUuid,
                            metadata: { type, timestamp, actorUserUuid: userUuid, syncedBy: input.userUuid },
                            ipAddress: input.ipAddress,
                            userAgent: input.userAgent,
                        },
                    });
                }
                await IdempotencyService.complete(tx, tenantUuid, key, ACTION_ROUTE, result, 200);
                return result;
            });
            for (const announce of afterCommit) announce();
            return result;
        } catch (error) {
            // The same action got in first, from a parallel request
            const winner = IdempotencyService.isClaimConflict(error) && (await replay());
            if (winner) return winner;
            throw error;
        }
    }

    //Sync individual action
    private static async syncAction(input: ActionInput & { action: OfflineAction }): Promise<SyncOutcome> {
        switch (input.action.type) {
            case "CLOCK_IN":
                return this.syncClockIn(input);

            case "CLOCK_OUT":
                return this.syncClockOut(input);

            case "BREAK_START":
                return this.syncBreakStart(input);

            case "BREAK_END":
                return this.syncBreakEnd(input);

            case "CASH_COUNT":
                return this.syncCashCount(input);

            case "ANNOUNCEMENT_READ":
                return this.syncAnnouncementRead(input);

            case "TASK_UPDATE":
                return this.syncTaskUpdate(input);

            default:
                throw new Error("UNKNOWN_ACTION_TYPE");
        }
    }

    private static async syncClockIn({ userUuid, storeUuid, action, within }: ActionInput): Promise<SyncOutcome> {
        const { data, timestamp, deviceId } = action;

        // Check if already clocked in online
        const existing = await within.tx.timeEntry.findFirst({
            where: { userUuid, storeUuid, clockOutAt: null },
        });

        if (existing) {
            // Conflict: user already clocked in
            const onlineTime = dayjs(existing.clockInAt);
            const offlineTime = dayjs(timestamp);

            if (Math.abs(onlineTime.diff(offlineTime, "minute")) > 5) {
                // Significant difference - flag for review
                await TimeEntryService.handleSyncConflict({
                    timeEntryUuid: existing.uuid,
                    reason: `Offline clock-in at ${timestamp} conflicts with online clock-in at ${existing.clockInAt.toISOString()}`,
                }, within.tx);

                return { conflict: true, reason: "ALREADY_CLOCKED_IN" };
            };

            // Small difference - accept online version
            return { conflict: false, acceptedOnline: true };
        };

        await TimeEntryService.clockIn({
            userUuid,
            storeUuid,
            deviceId,
            latitude: data.latitude,
            longitude: data.longitude,
            shiftUuid: data.shiftUuid,
            occurredAt: new Date(timestamp),
            within,
        });

        return { conflict: false, synced: true };
    }

    private static async syncClockOut({ tenantUuid, userUuid, storeUuid, action, within }: ActionInput): Promise<SyncOutcome> {
        const { data, timestamp, deviceId } = action;
        const timeEntry = await within.tx.timeEntry.findFirst({
            where: { userUuid, storeUuid, clockOutAt: null },
            select: { uuid: true },
        });

        if (!timeEntry) {
            // Conflict: no active clock-in found
            await within.tx.staffApprovalRequest.create({
                data: {
                    tenantUuid,
                    storeUuid,
                    requestedBy: userUuid,
                    approvalType: "MISSED_CLOCK_OUT",
                    requestData: {
                        offlineTimestamp: timestamp,
                        latitude: data.latitude,
                        longitude: data.longitude,
                    },
                    status: "PENDING",
                },
            });

            return { conflict: true, reason: "NO_ACTIVE_CLOCK_IN" };
        };

        await TimeEntryService.clockOut({
            userUuid,
            storeUuid,
            deviceId,
            latitude: data.latitude,
            longitude: data.longitude,
            occurredAt: new Date(timestamp),
            within,
        });

        return { conflict: false, synced: true };
    }

    // A device that clocked in offline knows no timeEntryUuid: the open entry
    private static async syncBreakStart({ tenantUuid, userUuid, storeUuid, action, within }: ActionInput): Promise<SyncOutcome> {
        const { timeEntryUuid, breakType } = action.data;
        const timeEntry = await within.tx.timeEntry.findFirst({
            where: { tenantUuid, storeUuid, userUuid, ...(timeEntryUuid ? { uuid: timeEntryUuid } : { clockOutAt: null }) },
            select: { uuid: true },
        });

        if (!timeEntry) {
            return { conflict: true, reason: "TIME_ENTRY_NOT_FOUND" };
        }

        await TimeEntryService.startBreak({
            timeEntryUuid: timeEntry.uuid,
            breakType,
            userUuid,
            occurredAt: new Date(action.timestamp),
            within,
        });

        return { conflict: false, synced: true };
    }

    // Likewise without a breakEntryUuid: the open break
    private static async syncBreakEnd({ tenantUuid, userUuid, storeUuid, action, within }: ActionInput): Promise<SyncOutcome> {
        const { breakEntryUuid } = action.data;
        // Break must belong to one of this user's time entries at this store
        const breakEntry = await within.tx.breakEntry.findFirst({
            where: {
                ...(breakEntryUuid ? { uuid: breakEntryUuid } : { breakEnd: null }),
                timeEntry: { tenantUuid, storeUuid, userUuid },
            },
            orderBy: { breakStart: "desc" },
            select: { uuid: true },
        });

        if (!breakEntry) {
            return { conflict: true, reason: "BREAK_NOT_FOUND" };
        }

        await TimeEntryService.endBreak({
            breakEntryUuid: breakEntry.uuid,
            userUuid,
            occurredAt: new Date(action.timestamp),
            within,
        });

        return { conflict: false, synced: true };
    }

    // For records with nowhere to flag it: the device's time if believable
    private static believable(timestamp: string): Date {
        const at = new Date(timestamp);
        return isWithinOfflineWindow(at) ? at : new Date();
    }

    private static async syncCashCount(input: ActionInput): Promise<SyncOutcome> {
        const { data, timestamp } = input.action;
        const { tx } = input.within;
        if (!data.drawerUuid) return { conflict: true, reason: "DRAWER_NOT_FOUND" };
        const drawer = await tx.cashDrawer.findFirst({
            where: {
                uuid: data.drawerUuid,
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
            },
            select: { uuid: true },
        });

        if (!drawer) {
            return { conflict: true, reason: "DRAWER_NOT_FOUND" };
        }

        // Whitelist denomination fields; never spread client data into the row
        const raw = data.denominations ?? {};
        const counts: Record<string, number> = {};
        let totalCoins = 0;
        let totalBills = 0;

        for (const [field, cents] of Object.entries(COIN_VALUES_CENTS)) {
            const n = this.toCount(raw[field]);
            counts[field] = n;
            totalCoins += n * cents;
        }
        for (const [field, cents] of Object.entries(BILL_VALUES_CENTS)) {
            const n = this.toCount(raw[field]);
            counts[field] = n;
            totalBills += n * cents;
        }

        // Cash counts are usually final, so just record it
        await tx.cashCount.create({
            data: {
                cashDrawerUuid: drawer.uuid,
                countType: data.countType,
                countedBy: input.userUuid,
                countedAt: this.believable(timestamp),
                ...counts,
                totalCoins,
                totalBills,
                totalCash: totalCoins + totalBills,
            },
        });

        return { conflict: false, synced: true };
    }

    private static async syncAnnouncementRead(input: ActionInput): Promise<SyncOutcome> {
        const { data } = input.action;
        const { tx } = input.within;
        if (!data.announcementUuid) return { conflict: true, reason: "ANNOUNCEMENT_NOT_FOUND" };
        const announcement = await tx.shiftAnnouncement.findFirst({
            where: {
                uuid: data.announcementUuid,
                tenantUuid: input.tenantUuid,
                OR: [{ storeUuid: input.storeUuid }, { storeUuid: null }],
            },
            select: { uuid: true, readBy: true },
        });

        if (announcement && !announcement.readBy.includes(input.userUuid)) {
            await tx.shiftAnnouncement.update({
                where: { uuid: announcement.uuid },
                data: {
                    readBy: {
                        push: input.userUuid,
                    },
                },
            });
        }

        return { conflict: false, synced: true };
    }

    private static async syncTaskUpdate(input: ActionInput): Promise<SyncOutcome> {
        const { data, timestamp } = input.action;
        const { tx } = input.within;
        if (!data.taskUuid) return { conflict: true, reason: "TASK_NOT_FOUND" };
        // Staff can only update tasks assigned to them at this store
        const task = await tx.staffTask.findFirst({
            where: {
                uuid: data.taskUuid,
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                assignedTo: input.userUuid,
            },
            select: { uuid: true },
        });

        if (!task) {
            return { conflict: true, reason: "TASK_NOT_FOUND" };
        }

        const { status } = data;
        if (!status) throw new Error("INVALID_TASK_STATUS");
        const isCompleted = status === TaskStatus.COMPLETED;

        await tx.staffTask.update({
            where: { uuid: task.uuid },
            data: {
                status,
                completedAt: isCompleted ? this.believable(timestamp) : undefined,
                completedBy: isCompleted ? input.userUuid : undefined,
                completionNotes: data.completionNotes,
            },
        });

        return { conflict: false, synced: true };
    }

    // Helper methods for preparing offline package
    private static async getUserProfile(userUuid: string) {
        return prisma.user.findUnique({
            where: { uuid: userUuid },
            select: {
                uuid: true,
                firstName: true,
                lastName: true,
                email: true,
                phoneNumber: true,
                profilePhoto: true,
                employmentStatus: true,
            },
        });
    }

    private static async getUserPermissions(userUuid: string, storeUuid: string) {
        const { PermissionManagementService } = await import("./PermissionManagement.service.ts");
        return PermissionManagementService.getUserPermissions({ userUuid, storeUuid });
    }

    private static async getTodayShifts(storeUuid: string) {
        const { ShiftManagementService } = await import("./ShiftManagement.service.ts");
        return ShiftManagementService.getStoreShifts({ storeUuid });
    }

    private static async getActiveStaff(storeUuid: string) {
        const { StaffManagementService } = await import("./StaffManagement.service.ts");
        const staff = await StaffManagementService.getStoreStaff(storeUuid, false);
        // Every till downloads this. Who has no PIN yet, or may open a
        // drawer, is for those who manage staff.
        return staff.map(({ userUuid, firstName, lastName, email, phoneNumber, profilePhoto, role, isPrimary, employmentStatus, canAccessPOS }) =>
            ({ userUuid, firstName, lastName, email, phoneNumber, profilePhoto, role, isPrimary, employmentStatus, canAccessPOS }));
    }

    private static async getActiveCashDrawer(userUuid: string, storeUuid: string) {
        const { CashDrawerService } = await import("./CashDrawer.service.ts");
        return CashDrawerService.getActiveDrawer({ userUuid, storeUuid });
    }

    private static async getMenuItems(tenantUuid: string, storeUuid: string) {
        return prisma.product.findMany({
            where: {
                tenantUuid,
                storeUuid,
                isActive: true,
            },
            select: {
                uuid: true,
                name: true,
                basePrice: true,
                imageUrls: true,
                categoryUuid: true,
            },
            take: 100, // Limit for offline package
        });
    }

    private static async getAnnouncements(userUuid: string, storeUuid: string) {
        const { StaffCommunicationService } = await import("./StaffCommunication.service.ts");
        return StaffCommunicationService.getActiveAnnouncements({ userUuid, storeUuid });
    }

    private static async getUserTasks(userUuid: string, storeUuid: string) {
        const { StaffCommunicationService } = await import("./StaffCommunication.service.ts");
        return StaffCommunicationService.getUserTasks({
            userUuid,
            storeUuid,
            status: "PENDING",
        });
    }

    // The store must belong to the authenticated tenant, and the user must
    // have an active assignment there.
    private static async assertStoreAccess(input: {
        tenantUuid: string;
        userUuid: string;
        storeUuid: string;
    }) {
        const membership = await prisma.userStore.findFirst({
            where: {
                userUuid: input.userUuid,
                storeUuid: input.storeUuid,
                tenantUuid: input.tenantUuid,
                isActive: true,
            },
            select: { uuid: true },
        });

        if (!membership) {
            if (!(await StoreStatusService.belongsToTenant(input.storeUuid, input.tenantUuid))) {
                throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
            }
            throw new Error("STORE_ACCESS_DENIED");
        }
    }

    private static toCount(value: unknown): number {
        const n = Number(value);
        return Number.isInteger(n) && n >= 0 ? n : 0;
    }
}