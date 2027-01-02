import dayjs from "dayjs";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { EventBus } from "../../events/eventBus.ts";
import { invalidateCache, withCache } from "../../infrastructure/cache/cache.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { DailyReconciliationService } from "../payment/DailyReconciliation.service.ts";
import { AppError } from "../../utils/AppError.ts";
import { storeLocalTime } from "../../utils/date.ts";

const shiftConflict = () => new AppError(409, "SHIFT_CONFLICT", "Staff member already has a shift at this time");

export class ShiftManagementService {
  
    static async createShift(input: {
        tenantUuid: string;
        storeUuid: string;
        userUuid: string;
        role: string;
        scheduledStart: Date;
        scheduledEnd: Date;
        shiftType?: string;
        requiredBreaks?: number;
        breakDuration?: number;
        notes?: string;
    }) {
        try {
            // Validate user has access to store
            const userStore = await prisma.userStore.findUnique({
                where: {
                    userUuid_storeUuid: {
                        userUuid: input.userUuid,
                        storeUuid: input.storeUuid,
                    },
                },
            });

            if (!userStore || !userStore.isActive) {
                throw new AppError(409, "STAFF_NO_STORE_ACCESS", "This person isn't assigned to that store");
            };

            // Check for conflicts
            const conflicts = await this.checkShiftConflicts({
                userUuid: input.userUuid,
                scheduledStart: input.scheduledStart,
                scheduledEnd: input.scheduledEnd,
            });

            if (conflicts.length > 0) {
                throw shiftConflict();
            };

            // Calculate required breaks based on shift length
            const shiftHours = dayjs(input.scheduledEnd).diff(
                dayjs(input.scheduledStart),
                "hour",
                true
            );

            let requiredBreaks = input.requiredBreaks ?? 0;
            if (shiftHours >= 8) {
                requiredBreaks = Math.max(requiredBreaks, 2); // 2 breaks for 8+ hour shift
            } else if (shiftHours >= 6) {
                requiredBreaks = Math.max(requiredBreaks, 1); // 1 break for 6+ hour shift
            };

            const shift = await prisma.shift.create({
                data: {
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    userUuid: input.userUuid,
                    role: (input.role as any) || userStore.role,
                    scheduledStart: input.scheduledStart,
                    scheduledEnd: input.scheduledEnd,
                    shiftType: (input.shiftType as any) || "REGULAR",
                    requiredBreaks,
                    breakDuration: input.breakDuration || 30,
                    status: "SCHEDULED",
                    notes: input.notes,
                },
            });

            logWithContext("info", "[Shift] Shift created", {
                shiftUuid: shift.uuid,
                userUuid: input.userUuid,
                scheduledStart: input.scheduledStart,
            });

            MetricsService.increment("shift.created", 1, {
                storeUuid: input.storeUuid,
            });

            // Invalidate cache
            await invalidateCache(`shifts:user:${input.userUuid}:*`);

            // Emit event
            EventBus.emit("SHIFT_CREATED", {
                shiftUuid: shift.uuid,
                userUuid: input.userUuid,
                storeUuid: input.storeUuid,
            });

            return shift;

        } catch (error: any) {
            logWithContext("error", "[Shift] Failed to create shift", {
                error: error.message,
            });
            throw error;
        }
    }

    private static async storeTimezone(storeUuid: string) {
        const store = await prisma.store.findUniqueOrThrow({ where: { uuid: storeUuid }, select: { timezone: true } });
        return DailyReconciliationService.safeTimezone(store.timezone);
    }

    // The shifts that start on a calendar day at the store, YYYY-MM-DD (today
    // there without one): its midnight to midnight, whatever the server's
    // clock, so 23 or 25 hours when the clocks change.
    static async getStoreShifts(input: {
        storeUuid: string;
        date?: string;
    }) {
        const timezone = await this.storeTimezone(input.storeUuid);
        const { start, end } = DailyReconciliationService.localDayWindow(
            timezone,
            input.date ?? storeLocalTime(new Date(), timezone).date
        );

        const shifts = await prisma.shift.findMany({
            where: {
                storeUuid: input.storeUuid,
                scheduledStart: { gte: start, lt: end },
                status: { notIn: ["CANCELLED"] },
            },
            include: {
                user: {
                    select: {
                        uuid: true,
                        firstName: true,
                        lastName: true,
                        profilePhoto: true,
                    },
                },
                timeEntry: {
                    select: {
                        uuid: true,
                        clockInAt: true,
                        clockOutAt: true,
                        hoursWorked: true,
                    },
                },
            },
            orderBy: { scheduledStart: "asc" },
        });

        return shifts.map((shift) => ({
            uuid: shift.uuid,
            userUuid: shift.userUuid,
            firstName: shift.user.firstName,
            lastName: shift.user.lastName,
            profilePhoto: shift.user.profilePhoto,
            role: shift.role,
            scheduledStart: shift.scheduledStart,
            scheduledEnd: shift.scheduledEnd,
            status: shift.status,
            actualStart: shift.actualStart,
            actualEnd: shift.actualEnd,
            requiredBreaks: shift.requiredBreaks,
            breakDuration: shift.breakDuration,
            timeEntry: shift.timeEntry,
        }));
    }

    // stores undefined = every store in the tenant
    static async getUserShifts(input: {
        tenantUuid: string;
        userUuid: string;
        daysAhead?: number;
        storeUuids?: string[];
    }) {
        const daysAhead = input.daysAhead || 7;
        // Keyed by tenant, range and visible stores too (invalidated by the
        // shifts:user:<userUuid>:* prefix)
        const scope = input.storeUuids ? [...input.storeUuids].sort().join(",") : "all";
        const cacheKey = `shifts:user:${input.userUuid}:${input.tenantUuid}-${daysAhead}-${scope}`;

        return withCache(cacheKey, 300, async () => {
            const now = new Date();
            const futureDate = dayjs().add(daysAhead, "day").toDate();

            return prisma.shift.findMany({
                where: {
                    tenantUuid: input.tenantUuid,
                    userUuid: input.userUuid,
                    ...(input.storeUuids && { storeUuid: { in: input.storeUuids } }),
                    scheduledStart: {
                        gte: now,
                        lte: futureDate,
                    },
                    status: { notIn: ["CANCELLED"] },
                },
                include: {
                    store: {
                        select: {
                            uuid: true,
                            name: true,
                            address: true,
                            latitude: true,
                            longitude: true,
                        },
                    },
                },
                orderBy: { scheduledStart: "asc" },
            });
        });
    }

    static async updateShift(input: {
        tenantUuid: string;
        shiftUuid: string;
        scheduledStart?: Date;
        scheduledEnd?: Date;
        role?: string;
        status?: string;
        notes?: string;
    }) {
        const shift = await prisma.shift.findFirst({
            where: { uuid: input.shiftUuid, tenantUuid: input.tenantUuid },
        });

        if (!shift) {
            throw new Error("SHIFT_NOT_FOUND");
        };

        // If rescheduling, check for conflicts
        if (input.scheduledStart || input.scheduledEnd) {
            const scheduledStart = input.scheduledStart || shift.scheduledStart;
            const scheduledEnd = input.scheduledEnd || shift.scheduledEnd;
            if (scheduledEnd <= scheduledStart) {
                throw new AppError(400, "VALIDATION_ERROR", "A shift has to end after it starts", [
                    { field: "scheduledEnd", message: "A shift has to end after it starts" },
                ]);
            }
            const conflicts = await this.checkShiftConflicts({
                userUuid: shift.userUuid,
                scheduledStart,
                scheduledEnd,
                excludeShiftUuid: input.shiftUuid,
            });

            if (conflicts.length > 0) {
                throw shiftConflict();
            }
        };

        const updated = await prisma.shift.update({
            where: { uuid: input.shiftUuid },
            data: {
                scheduledStart: input.scheduledStart,
                scheduledEnd: input.scheduledEnd,
                role: input.role as any,
                status: input.status as any,
                notes: input.notes,
            },
        });

        // Invalidate cache
        await invalidateCache(`shifts:user:${shift.userUuid}:*`);

        return updated;
    }

    static async cancelShift(input: {
        tenantUuid: string;
        shiftUuid: string;
        reason?: string;
    }) {
        const existing = await prisma.shift.findFirst({
            where: { uuid: input.shiftUuid, tenantUuid: input.tenantUuid },
            select: { uuid: true },
        });
        if (!existing) {
            throw new Error("SHIFT_NOT_FOUND");
        }

        const shift = await prisma.shift.update({
            where: { uuid: input.shiftUuid },
            data: {
                status: "CANCELLED",
                notes: input.reason,
            },
        });

        logWithContext("info", "[Shift] Shift cancelled", {
            shiftUuid: input.shiftUuid,
            reason: input.reason,
        });

        // Invalidate cache
        await invalidateCache(`shifts:user:${shift.userUuid}:*`);

        // Emit event
        EventBus.emit("SHIFT_CANCELLED", {
            shiftUuid: shift.uuid,
            userUuid: shift.userUuid,
            storeUuid: shift.storeUuid,
        });

        return shift;
    }

    static async requestShiftSwap(input: {
        shiftUuid: string;
        requestedBy: string;
        requestedWith?: string; // Specific person to swap with
        reason: string;
    }) {
        const shift = await prisma.shift.findUnique({
            where: { uuid: input.shiftUuid },
        });

        if (!shift) {
            throw new Error("SHIFT_NOT_FOUND");
        }

        if (shift.userUuid !== input.requestedBy) {
            throw new Error("NOT_YOUR_SHIFT");
        }

        if (shift.status !== "SCHEDULED") {
            throw new Error("SHIFT_NOT_SWAPPABLE");
        }

        const swapRequest = await prisma.shiftSwapRequest.create({
            data: {
                shiftUuid: input.shiftUuid,
                requestedBy: input.requestedBy,
                requestedWith: input.requestedWith,
                reason: input.reason,
                status: "PENDING",
            },
        });

        logWithContext("info", "[Shift] Swap request created", {
            shiftUuid: input.shiftUuid,
            requestedBy: input.requestedBy,
        });

        // Emit event
        EventBus.emit("SHIFT_SWAP_REQUESTED", {
            swapRequestUuid: swapRequest.uuid,
            shiftUuid: input.shiftUuid,
            requestedBy: input.requestedBy,
        });

        return swapRequest;
    }

    // PENDING -> APPROVED/REJECTED once, by someone not party to the swap
    static async respondToShiftSwap(input: {
        tenantUuid: string;
        swapRequestUuid: string;
        managerUuid: string;
        approved: boolean;
        notes?: string;
    }) {
        // ShiftSwapRequest has no tenantUuid: its tenant is its shift's
        const existing = await prisma.shiftSwapRequest.findFirst({
            where: { uuid: input.swapRequestUuid, shift: { tenantUuid: input.tenantUuid } },
            select: { requestedBy: true, requestedWith: true },
        });
        if (!existing) {
            throw new Error("SWAP_REQUEST_NOT_FOUND");
        }
        if (existing.requestedBy === input.managerUuid || existing.requestedWith === input.managerUuid) {
            throw new Error("SWAP_SELF_APPROVE");
        }

        const { count } = await prisma.shiftSwapRequest.updateMany({
            where: { uuid: input.swapRequestUuid, status: "PENDING" },
            data: {
                status: input.approved ? "APPROVED" : "REJECTED",
                managerApproved: input.approved,
                managerUuid: input.managerUuid,
                managerNotes: input.notes,
                respondedAt: new Date(),
            },
        });
        if (count === 0) {
            throw new Error("SWAP_NOT_PENDING");
        }
        const swapRequest = await prisma.shiftSwapRequest.findUniqueOrThrow({ where: { uuid: input.swapRequestUuid } });

        logWithContext("info", "[Shift] Swap request responded", {
            swapRequestUuid: input.swapRequestUuid,
            approved: input.approved,
        });

        return swapRequest;
    }

    private static async checkShiftConflicts(input: {
        userUuid: string;
        scheduledStart: Date;
        scheduledEnd: Date;
        excludeShiftUuid?: string;
    }) {
        // They overlap when each starts before the other ends. One that starts
        // as another ends doesn't.
        const where: any = {
            userUuid: input.userUuid,
            status: { notIn: ["CANCELLED"] },
            scheduledStart: { lt: input.scheduledEnd },
            scheduledEnd: { gt: input.scheduledStart },
        };

        if (input.excludeShiftUuid) {
            where.uuid = { not: input.excludeShiftUuid };
        };

        return prisma.shift.findMany({ where });
    }

    static async markNoShow(input: {
        shiftUuid: string;
        markedBy: string;
    }) {
        const shift = await prisma.shift.update({
            where: { uuid: input.shiftUuid },
            data: { status: "NO_SHOW" },
        });

        logWithContext("warn", "[Shift] Marked as no-show", {
            shiftUuid: input.shiftUuid,
            userUuid: shift.userUuid,
        });

        MetricsService.increment("shift.no_show", 1, {
            storeUuid: shift.storeUuid,
        });

        return shift;
    }

    // The day's shifts by the part of it they start in, on the store's clock:
    // morning from 06:00, afternoon from 14:00, evening from 22:00 to 06:00
    static async getShiftCoverage(input: {
        storeUuid: string;
        date: string;
    }) {
        const [timezone, shifts] = await Promise.all([this.storeTimezone(input.storeUuid), this.getStoreShifts(input)]);
        const startingBetween = (from: string, to: string) => shifts.filter(({ scheduledStart }) => {
            const { time } = storeLocalTime(scheduledStart, timezone);
            return time >= from && time < to;
        });

        return {
            morning: startingBetween("06:00", "14:00"),
            afternoon: startingBetween("14:00", "22:00"),
            evening: [...startingBetween("00:00", "06:00"), ...startingBetween("22:00", "24:00")],
        };
    }

}
