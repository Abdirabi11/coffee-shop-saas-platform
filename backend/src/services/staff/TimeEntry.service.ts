import dayjs from "dayjs";
import type { BreakType, Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { EventBus } from "../../events/eventBus.ts";
import { StoreStatusService } from "../store/StoreStatus.service.ts";
import { isWithinOfflineWindow } from "../../validators/sync.validator.ts";

type Tx = Prisma.TransactionClient;

// Offline sync records an action and its result in one transaction: the
// methods below then work inside it, and leave their events for its commit
export type Within = { tx: Tx; afterCommit: Array<() => void> };

// A difference this small between the device's time and ours needs no review
const UNREMARKABLE_MS = 5 * 60 * 1000;

const inTransaction = <T>(within: Within | undefined, work: (tx: Tx) => Promise<T>): Promise<T> =>
    within ? work(within.tx) : prisma.$transaction(work);

const joinReasons = (...reasons: Array<string | null | undefined>) => reasons.filter(Boolean).join("; ") || undefined;

export class TimeEntryService {

    // When a clock or break event happened (docs/plan/ARCHITECTURE.md §6.6).
    // Without occurredAt: now. With it, the device's time if it is recent,
    // follows the entry's previous event and clashes with no other entry;
    // otherwise our own. A `flag` is why somebody should look at it.
    private static async resolveTime(input: {
        occurredAt?: Date;
        previousEvent?: Date;
        clashes?: (at: Date) => Promise<boolean>;
    }): Promise<{ at: Date; flag?: string }> {
        const now = new Date();
        const { occurredAt, previousEvent } = input;
        if (!occurredAt) return { at: now };

        const problem =
            !isWithinOfflineWindow(occurredAt, now) ? "is more than 72 hours ago or in the future"
            : previousEvent && occurredAt < previousEvent ? "is before the previous clock or break event"
            : (await input.clashes?.(occurredAt)) ? "overlaps another time entry"
            : null;

        if (problem) {
            // The previous event may be up to two minutes ahead of our clock
            const at = previousEvent && previousEvent > now ? previousEvent : now;
            return { at, flag: `Device time ${occurredAt.toISOString()} ${problem}; recorded at server time ${at.toISOString()}` };
        }
        const remarkable = Math.abs(now.getTime() - occurredAt.getTime()) > UNREMARKABLE_MS;
        return {
            at: occurredAt,
            flag: remarkable ? `Recorded offline at ${occurredAt.toISOString()}, synced at ${now.toISOString()}` : undefined,
        };
    }

    // The latest thing that happened on an entry
    private static async lastEvent(tx: Tx, entry: { uuid: string; clockInAt: Date }): Promise<Date> {
        const breaks = await tx.breakEntry.findMany({
            where: { timeEntryUuid: entry.uuid },
            select: { breakStart: true, breakEnd: true },
        });
        return new Date(Math.max(
            entry.clockInAt.getTime(),
            ...breaks.map((b) => (b.breakEnd ?? b.breakStart).getTime())
        ));
    }

    private static async flagEntry(tx: Tx, entry: { uuid: string; approvalReason: string | null }, flag: string) {
        await tx.timeEntry.update({
            where: { uuid: entry.uuid },
            data: { requiresApproval: true, approvalReason: joinReasons(entry.approvalReason, flag) },
        });
    }

    // The caller's own entry, locked so its breaks and clock-out take turns
    private static async lockEntry(tx: Tx, timeEntryUuid: string, userUuid: string) {
        if (!timeEntryUuid || !userUuid) return null;
        await tx.$queryRaw`SELECT 1 FROM "TimeEntry" WHERE "uuid" = ${timeEntryUuid} AND "userUuid" = ${userUuid} FOR UPDATE`;
        return tx.timeEntry.findFirst({ where: { uuid: timeEntryUuid, userUuid } });
    }
  
    //Clock in (offline-capable)
    static async clockIn(input: {
        userUuid: string;
        storeUuid: string;
        deviceId: string;
        latitude?: number;
        longitude?: number;
        shiftUuid?: string; // If clocking in for scheduled shift
        occurredAt?: Date; // When it happened, by the device's clock (resolveTime)
        within?: Within;
    }) {
        const client = input.within?.tx ?? prisma;
        try {
            // 1. Verify user has access to store
            const userStore = await client.userStore.findUnique({
                where: {
                    userUuid_storeUuid: {
                        userUuid: input.userUuid,
                        storeUuid: input.storeUuid,
                    },
                },
            });

            if (!userStore || !userStore.isActive) {
                throw new Error("STAFF_NO_STORE_ACCESS");
            }

            // 2. The store must be operating
            await StoreStatusService.assertOperational(input.storeUuid, client);

            // 3. Geofencing check (if coordinates provided)
            let distanceFromStore: number | undefined;
            let geofenceViolation = false;

            if (input.latitude && input.longitude) {
                const store = await client.store.findUnique({
                    where: { uuid: input.storeUuid },
                    select: { latitude: true, longitude: true },
                });

                if (store?.latitude && store?.longitude) {
                    distanceFromStore = this.calculateDistance(
                        input.latitude,
                        input.longitude,
                        store.latitude.toNumber(),
                        store.longitude.toNumber()
                    );

                    // Check if within 100 meters (configurable)
                    const maxDistance = 100; // meters
                    geofenceViolation = distanceFromStore > maxDistance;

                    logWithContext("info", "[TimeEntry] Geofence check", {
                        userUuid: input.userUuid,
                        distance: distanceFromStore,
                        violation: geofenceViolation,
                    });
                }
            }

            // 4-6. Under a lock on the user's row, so two clock-ins can't both
            // pass the checks: one open time entry per person across every
            // store (being clocked in at two stores at once is paid twice),
            // and a shift only if it is theirs, at this store, and not
            // already worked.
            const timeEntry = await inTransaction(input.within, async (tx) => {
                await tx.$queryRaw`SELECT 1 FROM "User" WHERE "uuid" = ${input.userUuid} FOR UPDATE`;

                const existingEntry = await tx.timeEntry.findFirst({
                    where: { userUuid: input.userUuid, clockOutAt: null },
                    select: { storeUuid: true },
                });
                if (existingEntry) {
                    throw new Error(existingEntry.storeUuid === input.storeUuid
                        ? "ALREADY_CLOCKED_IN"
                        : "ALREADY_CLOCKED_IN_ELSEWHERE");
                }

                const { at, flag } = await this.resolveTime({
                    occurredAt: input.occurredAt,
                    clashes: async (when) => (await tx.timeEntry.count({
                        where: { userUuid: input.userUuid, clockInAt: { lte: when }, clockOutAt: { gt: when } },
                    })) > 0,
                });

                // Check if late (if scheduled shift exists)
                let requiresApproval = false;
                let approvalReason: string | undefined;
                let shift;

                if (input.shiftUuid) {
                    shift = await tx.shift.findFirst({
                        where: { uuid: input.shiftUuid, userUuid: input.userUuid, storeUuid: input.storeUuid },
                    });
                    if (!shift || shift.status !== "SCHEDULED") {
                        throw new Error("SHIFT_NOT_FOUND");
                    }

                    const scheduledStart = dayjs(shift.scheduledStart);
                    const actualStart = dayjs(at);
                    const minutesLate = actualStart.diff(scheduledStart, "minute");

                    if (minutesLate > 5) {
                        // Late by more than 5 minutes
                        requiresApproval = true;
                        approvalReason = `Clocked in ${minutesLate} minutes late`;
                    }
                }

                // Get pay rate
                const tenantUser = await tx.tenantUser.findUnique({
                    where: {
                        tenantUuid_userUuid: {
                            tenantUuid: userStore.tenantUuid,
                            userUuid: input.userUuid,
                        },
                    },
                });

                // Create time entry
                const timeEntry = await tx.timeEntry.create({
                    data: {
                        tenantUuid: userStore.tenantUuid,
                        storeUuid: input.storeUuid,
                        userUuid: input.userUuid,
                        shiftUuid: shift?.uuid,
                        clockInAt: at,
                        clockInDevice: input.deviceId,
                        clockInLat: input.latitude,
                        clockInLng: input.longitude,
                        clockInDistanceM: distanceFromStore,
                        payRate: tenantUser?.payRate,
                        requiresApproval: requiresApproval || geofenceViolation || !!flag,
                        approvalReason: joinReasons(approvalReason || (geofenceViolation ? "Geofence violation" : undefined), flag),
                        syncedAt: input.occurredAt && new Date(),
                    },
                });

                // Update shift status
                if (shift) {
                    await tx.shift.update({
                        where: { uuid: shift.uuid },
                        data: {
                            status: "IN_PROGRESS",
                            actualStart: at,
                        },
                    });
                };

                return timeEntry;
            });

            logWithContext("info", "[TimeEntry] Clock in successful", {
                timeEntryUuid: timeEntry.uuid,
                userUuid: input.userUuid,
                requiresApproval: timeEntry.requiresApproval,
                geofenceViolation,
            });

            MetricsService.increment("time_entry.clock_in", 1, {
                storeUuid: input.storeUuid,
            });

            if (geofenceViolation) {
                MetricsService.increment("time_entry.geofence_violation", 1);
            };

            // Emit event
            const announce = () => EventBus.emit("STAFF_CLOCKED_IN", {
                timeEntryUuid: timeEntry.uuid,
                userUuid: input.userUuid,
                storeUuid: input.storeUuid,
                requiresApproval: timeEntry.requiresApproval,
            });
            if (input.within) input.within.afterCommit.push(announce);
            else announce();

            return {
                timeEntry,
                requiresApproval: timeEntry.requiresApproval,
                approvalReason: timeEntry.approvalReason,
                geofenceViolation,
                distanceFromStore,
            };

        } catch (error: any) {
            logWithContext("error", "[TimeEntry] Clock in failed", {
                error: error.message,
                userUuid: input.userUuid,
            });

            MetricsService.increment("time_entry.clock_in.error", 1);

            throw error;
        }
    }

    //Clock out (offline-capable)
    static async clockOut(input: {
        userUuid: string;
        storeUuid: string;
        deviceId: string;
        latitude?: number;
        longitude?: number;
        occurredAt?: Date; // When it happened, by the device's clock (resolveTime)
        within?: Within;
    }) {
        const client = input.within?.tx ?? prisma;
        try {
            // Calculate distance from store (if coordinates provided)
            let distanceFromStore: number | undefined;

            if (input.latitude && input.longitude) {
                const store = await client.store.findUnique({
                    where: { uuid: input.storeUuid },
                    select: { latitude: true, longitude: true },
                });

                if (store?.latitude && store?.longitude) {
                    distanceFromStore = this.calculateDistance(
                        input.latitude,
                        input.longitude,
                        store.latitude.toNumber(),
                        store.longitude.toNumber()
                    );
                }
            }

            const { timeEntry, updated, hoursWorked, totalPay } = await inTransaction(input.within, async (tx) => {
                // Find active time entry
                const open = await tx.timeEntry.findFirst({
                    where: { userUuid: input.userUuid, storeUuid: input.storeUuid, clockOutAt: null },
                    select: { uuid: true },
                });
                const timeEntry = open && await this.lockEntry(tx, open.uuid, input.userUuid);
                if (!timeEntry || timeEntry.clockOutAt) {
                    throw new Error("NOT_CLOCKED_IN");
                }

                const { at, flag } = await this.resolveTime({
                    occurredAt: input.occurredAt,
                    previousEvent: input.occurredAt && await this.lastEvent(tx, timeEntry),
                    clashes: async (when) => (await tx.timeEntry.count({
                        where: {
                            userUuid: input.userUuid,
                            uuid: { not: timeEntry.uuid },
                            clockInAt: { lt: when },
                            clockOutAt: { gt: timeEntry.clockInAt },
                        },
                    })) > 0,
                });
                const closed = await this.closeEntry(tx, timeEntry, {
                    at,
                    deviceId: input.deviceId,
                    latitude: input.latitude,
                    longitude: input.longitude,
                    distanceFromStore,
                    autoReason: flag && joinReasons(timeEntry.approvalReason, flag),
                });
                return { timeEntry, ...closed };
            });

            logWithContext("info", "[TimeEntry] Clock out successful", {
                timeEntryUuid: timeEntry.uuid,
                userUuid: input.userUuid,
                hoursWorked: hoursWorked.toFixed(2),
            });

            MetricsService.increment("time_entry.clock_out", 1, {
                storeUuid: input.storeUuid,
            });

            MetricsService.histogram("time_entry.hours_worked", hoursWorked);

            // Emit event
            const announce = () => EventBus.emit("STAFF_CLOCKED_OUT", {
                timeEntryUuid: timeEntry.uuid,
                userUuid: input.userUuid,
                storeUuid: input.storeUuid,
                hoursWorked,
                totalPay,
            });
            if (input.within) input.within.afterCommit.push(announce);
            else announce();

            return updated;

        } catch (error: any) {
            logWithContext("error", "[TimeEntry] Clock out failed", {
                error: error.message,
                userUuid: input.userUuid,
            });

            MetricsService.increment("time_entry.clock_out.error", 1);

            throw error;
        }
    }

    // Clock-out bookkeeping for an open entry: hours, breaks, pay, and the
    // shift it belongs to. Shared by clockOut and by access revocation
    // (removed staff are clocked out). An autoReason flags the entry for
    // approval: it wasn't clocked out by the person, or not at the time. A break still open is ended at `at`.
    static async closeEntry(
        client: Prisma.TransactionClient,
        timeEntry: { uuid: string; clockInAt: Date; payRate: number | null; shiftUuid: string | null },
        data: {
            at: Date;
            deviceId?: string;
            latitude?: number;
            longitude?: number;
            distanceFromStore?: number;
            autoReason?: string;
        }
    ) {
        await client.breakEntry.updateMany({
            where: { timeEntryUuid: timeEntry.uuid, breakEnd: null },
            data: { breakEnd: data.at },
        });

        // Break time: all of it is recorded; only UNPAID and MEAL breaks come
        // off the paid hours (PAID rest breaks are working time)
        const breaks = await client.breakEntry.findMany({
            where: { timeEntryUuid: timeEntry.uuid },
            select: { breakStart: true, breakEnd: true, breakType: true },
        });
        let totalBreakMinutes = 0;
        let unpaidBreakMinutes = 0;
        for (const b of breaks) {
            if (!b.breakEnd) continue;
            const minutes = dayjs(b.breakEnd).diff(dayjs(b.breakStart), "minute", true);
            totalBreakMinutes += minutes;
            if (b.breakType !== "PAID") unpaidBreakMinutes += minutes;
        }

        // Paid hours: time on the clock minus unpaid breaks. hoursWorked is
        // what payroll (PayrollExport) sums, so it holds paid hours.
        const elapsedHours = dayjs(data.at).diff(dayjs(timeEntry.clockInAt), "hour", true);
        const hoursWorked = Math.max(0, elapsedHours - unpaidBreakMinutes / 60);

        // Calculate pay
        const payRate = timeEntry.payRate || 0;
        const totalPay = Math.round(hoursWorked * payRate);

        // Update time entry
        const updated = await client.timeEntry.update({
            where: { uuid: timeEntry.uuid },
            data: {
                clockOutAt: data.at,
                clockOutDevice: data.deviceId ?? (data.autoReason ? "SYSTEM" : undefined),
                clockOutLat: data.latitude,
                clockOutLng: data.longitude,
                clockOutDistanceM: data.distanceFromStore,
                hoursWorked: Number(hoursWorked.toFixed(2)),
                breakMinutes: Math.round(totalBreakMinutes),
                totalPay,
                ...(data.autoReason && { requiresApproval: true, approvalReason: data.autoReason }),
            },
        });

        // Update shift status
        if (timeEntry.shiftUuid) {
            await client.shift.update({
                where: { uuid: timeEntry.shiftUuid },
                data: {
                    status: "COMPLETED",
                    actualEnd: data.at,
                },
            });
        }

        return { updated, hoursWorked, totalPay };
    }

    static async startBreak(input: {
        timeEntryUuid: string;
        breakType?: string;
        userUuid: string; // the caller; only their own time entry
        occurredAt?: Date; // When it happened, by the device's clock (resolveTime)
        within?: Within;
    }) {
        const breakEntry = await inTransaction(input.within, async (tx) => {
            // Someone else's (or no) entry reads as not found
            const timeEntry = await this.lockEntry(tx, input.timeEntryUuid, input.userUuid);
            if (!timeEntry) {
                throw new Error("TIME_ENTRY_NOT_FOUND");
            }
            // A break belongs inside a shift that is still on the clock
            if (timeEntry.clockOutAt) {
                throw new Error("NOT_CLOCKED_IN");
            }

            // Check if already on break
            const activeBreak = await tx.breakEntry.findFirst({
                where: { timeEntryUuid: timeEntry.uuid, breakEnd: null },
            });
            if (activeBreak) {
                throw new Error("ALREADY_ON_BREAK");
            }

            const { at, flag } = await this.resolveTime({
                occurredAt: input.occurredAt,
                previousEvent: input.occurredAt && await this.lastEvent(tx, timeEntry),
            });
            if (flag) await this.flagEntry(tx, timeEntry, flag);

            return tx.breakEntry.create({
                data: {
                    timeEntryUuid: timeEntry.uuid,
                    shiftUuid: timeEntry.shiftUuid,
                    breakStart: at,
                    breakType: input.breakType as BreakType | undefined,
                },
            });
        });

        logWithContext("info", "[TimeEntry] Break started", {
            breakEntryUuid: breakEntry.uuid,
            timeEntryUuid: input.timeEntryUuid,
        });

        return breakEntry;
    }

    static async endBreak(input: {
        breakEntryUuid: string;
        userUuid: string; // the caller; only their own break
        occurredAt?: Date; // When it happened, by the device's clock (resolveTime)
        within?: Within;
    }) {
        if (!input.breakEntryUuid || !input.userUuid) {
            throw new Error("BREAK_NOT_FOUND");
        }

        const updated = await inTransaction(input.within, async (tx) => {
            // Someone else's break reads as not found
            const owned = { uuid: input.breakEntryUuid, timeEntry: { userUuid: input.userUuid } };
            const found = await tx.breakEntry.findFirst({ where: owned, select: { timeEntryUuid: true } });
            const timeEntry = found && await this.lockEntry(tx, found.timeEntryUuid, input.userUuid);
            const breakEntry = timeEntry && await tx.breakEntry.findFirst({ where: owned });
            if (!breakEntry) {
                throw new Error("BREAK_NOT_FOUND");
            }
            if (breakEntry.breakEnd) {
                throw new Error("BREAK_ALREADY_ENDED");
            }

            const { at, flag } = await this.resolveTime({
                occurredAt: input.occurredAt,
                previousEvent: input.occurredAt && await this.lastEvent(tx, timeEntry),
            });
            if (flag) await this.flagEntry(tx, timeEntry, flag);

            return tx.breakEntry.update({
                where: { uuid: breakEntry.uuid },
                data: { breakEnd: at, duration: dayjs(at).diff(dayjs(breakEntry.breakStart), "minute") },
            });
        });

        logWithContext("info", "[TimeEntry] Break ended", {
            breakEntryUuid: input.breakEntryUuid,
            duration: updated.duration,
        });

        return updated;
    }

    //Approve time entry (for late clock-ins, etc.)
    static async approveTimeEntry(input: {
        tenantUuid: string;
        timeEntryUuid: string;
        approvedBy: string;
    }) {
        const existing = await prisma.timeEntry.findFirst({
            where: { uuid: input.timeEntryUuid, tenantUuid: input.tenantUuid },
            select: { userUuid: true },
        });
        if (!existing) {
            throw new Error("TIME_ENTRY_NOT_FOUND");
        }
        // Nobody signs off their own hours
        if (existing.userUuid === input.approvedBy) {
            throw new Error("TIME_ENTRY_SELF_APPROVE");
        }

        const timeEntry = await prisma.timeEntry.update({
            where: { uuid: input.timeEntryUuid },
            data: {
                requiresApproval: false,
                approvedBy: input.approvedBy,
                approvedAt: new Date(),
            },
        });

        logWithContext("info", "[TimeEntry] Time entry approved", {
            timeEntryUuid: input.timeEntryUuid,
            approvedBy: input.approvedBy,
        });

        return timeEntry;
    }

    static async handleSyncConflict(input: {
        timeEntryUuid: string;
        reason: string;
    }, client: Tx = prisma) {
        await client.timeEntry.update({
            where: { uuid: input.timeEntryUuid },
            data: {
                syncConflict: true,
                conflictReason: input.reason,
                requiresApproval: true,
            },
        });

        logWithContext("warn", "[TimeEntry] Sync conflict flagged", {
            timeEntryUuid: input.timeEntryUuid,
            reason: input.reason,
        });

        MetricsService.increment("time_entry.sync_conflict", 1);

        // Create approval request
        const timeEntry = await client.timeEntry.findUnique({
            where: { uuid: input.timeEntryUuid },
        });

        if (timeEntry) {
            await client.staffApprovalRequest.create({
                data: {
                    tenantUuid: timeEntry.tenantUuid,
                    storeUuid: timeEntry.storeUuid,
                    requestedBy: timeEntry.userUuid,
                    approvalType: "MISSED_CLOCK_OUT",
                    requestData: {
                        timeEntryUuid: input.timeEntryUuid,
                        reason: input.reason,
                    },
                    status: "PENDING",
                },
            });
        }
    }

    //Calculate distance between two coordinates (Haversine formula)
    private static calculateDistance(
        lat1: number,
        lon1: number,
        lat2: number,
        lon2: number
    ): number {
        const R = 6371000; // Earth's radius in meters
        const φ1 = (lat1 * Math.PI) / 180;
        const φ2 = (lat2 * Math.PI) / 180;
        const Δφ = ((lat2 - lat1) * Math.PI) / 180;
        const Δλ = ((lon2 - lon1) * Math.PI) / 180;

        const a =
            Math.sin(Δφ / 2) * Math.sin(Δφ / 2) +
            Math.cos(φ1) * Math.cos(φ2) * Math.sin(Δλ / 2) * Math.sin(Δλ / 2);

        const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));

        return R * c; // Distance in meters
    }

    static async getActiveTimeEntries(storeUuid: string) {
        return prisma.timeEntry.findMany({
            where: {
                storeUuid,
                clockOutAt: null,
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
                breakEntries: {
                    where: { breakEnd: null },
                },
            },
            orderBy: { clockInAt: "asc" },
        });
    }

    // Hours at a store that wait for approval, oldest first, with what is
    // needed to decide. No pay and no coordinates.
    static async getPendingTimeEntries(input: { tenantUuid: string; storeUuid: string; limit: number }) {
        const where = { tenantUuid: input.tenantUuid, storeUuid: input.storeUuid, requiresApproval: true };
        const [entries, total] = await Promise.all([
            prisma.timeEntry.findMany({
                where,
                select: {
                    uuid: true,
                    userUuid: true,
                    clockInAt: true,
                    clockOutAt: true, // null: still clocked in
                    hoursWorked: true,
                    breakMinutes: true,
                    approvalReason: true,
                    syncedAt: true, // set when it was recorded offline
                    syncConflict: true,
                    conflictReason: true,
                    user: { select: { firstName: true, lastName: true } },
                    breakEntries: {
                        select: { uuid: true, breakStart: true, breakEnd: true, breakType: true },
                        orderBy: { breakStart: "asc" },
                    },
                    shift: { select: { scheduledStart: true, scheduledEnd: true } },
                },
                orderBy: [{ clockInAt: "asc" }, { uuid: "asc" }],
                take: input.limit,
            }),
            prisma.timeEntry.count({ where }),
        ]);
        return { entries, total };
    }

    //Get time entries for user (for payroll)
    // storeUuids limits the result to those stores (undefined = every store in
    // the tenant). Pay (payRate snapshot, totalPay) only when includePay.
    static async getUserTimeEntries(input: {
        tenantUuid: string;
        userUuid: string;
        periodStart: Date;
        periodEnd: Date;
        storeUuids?: string[];
        includePay: boolean;
    }) {
        return prisma.timeEntry.findMany({
            where: {
                tenantUuid: input.tenantUuid,
                userUuid: input.userUuid,
                ...(input.storeUuids && { storeUuid: { in: input.storeUuids } }),
                clockInAt: {
                    gte: input.periodStart,
                    lte: input.periodEnd,
                },
            },
            include: {
                breakEntries: true,
                shift: {
                    select: {
                        scheduledStart: true,
                        scheduledEnd: true,
                        role: true,
                    },
                },
            },
            omit: { payRate: !input.includePay, totalPay: !input.includePay },
            orderBy: { clockInAt: "asc" },
        });
    }
}