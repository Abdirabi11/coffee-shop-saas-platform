import bcrypt from "bcrypt";
import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts";
import { EventBus } from "../../events/eventBus.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import type { Request } from "express";
import { AppError } from "../../utils/AppError.ts";
import { signPosToken } from "../../utils/jwt.ts";

type Terminal = NonNullable<Request["terminal"]>;

const SESSION_MS = 12 * 60 * 60 * 1000;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_FAILURES = 5;

// Compared against when there is no hash to check, so an unknown person
// takes as long to refuse as a wrong PIN
const DUMMY_HASH = bcrypt.hashSync("no such person", 10);

// Who may unlock a till: assigned to its store with POS access, a current
// member of the business, not banned, and with a PIN
const onRoster = (terminal: Terminal) => ({
    tenantUuid: terminal.tenantUuid,
    storeUuid: terminal.storeUuid,
    isActive: true,
    canAccessPOS: true,
    user: {
        pinHash: { not: null },
        isBanned: false,
        isGloballyBanned: false,
        tenantUsers: { some: { tenantUuid: terminal.tenantUuid, isActive: true } },
    },
}) satisfies Prisma.UserStoreWhereInput;

const displayName = (user: { firstName: string; lastName: string }) =>
    [user.firstName, user.lastName && `${user.lastName[0]}.`].filter(Boolean).join(" ");

export class PosSessionService {
    static async roster(terminal: Terminal) {
        const staff = await prisma.userStore.findMany({
            where: onRoster(terminal),
            select: { userUuid: true, role: true, user: { select: { firstName: true, lastName: true } } },
            orderBy: [{ user: { firstName: "asc" } }, { userUuid: "asc" }],
        });
        return staff.map(({ userUuid, role, user }) => ({ userUuid, displayName: displayName(user), role }));
    }

    // The person is chosen first and only their own hash is compared: staff
    // may share a PIN without becoming each other.
    //
    // The assignment row stays locked during the comparison, so parallel
    // guesses queue up and each is counted before the next is looked at.
    // Lock order: Terminal, UserStore, PosSession.
    static async unlock(input: { terminal: Terminal; userUuid: string; pin: string }) {
        const { terminal, userUuid } = input;

        // Returned, not thrown: a throw would roll the failure count back
        const outcome = await prisma.$transaction(async (tx) => {
            const [live] = await tx.$queryRaw<unknown[]>`
                SELECT 1 FROM "Terminal" WHERE "uuid" = ${terminal.uuid} AND "revokedAt" IS NULL FOR UPDATE
            `;
            if (!live) return { result: "TERMINAL_REVOKED" as const };

            await tx.$queryRaw`
                SELECT 1 FROM "UserStore"
                WHERE "userUuid" = ${userUuid} AND "storeUuid" = ${terminal.storeUuid} AND "tenantUuid" = ${terminal.tenantUuid}
                FOR UPDATE
            `;
            // Read after the lock: a termination or PIN reset that got there
            // first has already changed these
            const staff = await tx.userStore.findFirst({
                where: { ...onRoster(terminal), userUuid },
                select: {
                    uuid: true, role: true, pinFailedAttempts: true, pinLockedUntil: true,
                    user: { select: { firstName: true, lastName: true, pinHash: true, tokenVersion: true } },
                },
            });

            const now = new Date();
            if (staff?.pinLockedUntil && staff.pinLockedUntil > now) {
                return { result: "LOCKED" as const, until: staff.pinLockedUntil };
            }

            const matches = await bcrypt.compare(input.pin, staff?.user.pinHash ?? DUMMY_HASH);
            if (!staff) return { result: "INVALID" as const };

            if (!matches) {
                // A lockout that has run out starts the count again
                const failures = (staff.pinLockedUntil ? 0 : staff.pinFailedAttempts) + 1;
                const until = failures >= MAX_FAILURES ? new Date(now.getTime() + LOCKOUT_MS) : null;
                await tx.userStore.update({
                    where: { uuid: staff.uuid },
                    data: { pinFailedAttempts: failures, pinLockedUntil: until },
                });
                return until ? { result: "LOCKED" as const, until } : { result: "INVALID" as const };
            }

            await tx.userStore.update({
                where: { uuid: staff.uuid },
                data: { pinFailedAttempts: 0, pinLockedUntil: null },
            });
            const ended = await this.endOpen(tx, { terminalUuid: terminal.uuid });
            const session = await tx.posSession.create({
                data: {
                    terminalUuid: terminal.uuid,
                    tenantUuid: terminal.tenantUuid,
                    storeUuid: terminal.storeUuid,
                    userUuid,
                    expiresAt: new Date(now.getTime() + SESSION_MS),
                },
            });
            return { result: "OK" as const, ended, session, staff };
        });

        if (outcome.result !== "OK") {
            logWithContext("warn", "[PosSession] Unlock refused", {
                terminalUuid: terminal.uuid, storeUuid: terminal.storeUuid, userUuid, reason: outcome.result,
            });
            MetricsService.increment("pos.unlock.failed", 1);
        }
        if (outcome.result === "TERMINAL_REVOKED") {
            throw new AppError(401, "TERMINAL_UNAUTHORIZED", "This terminal is not registered");
        }
        if (outcome.result === "LOCKED") {
            throw new AppError(423, "PIN_LOCKED", "Too many wrong PINs. Try again later.", {
                retryAfter: Math.max(1, Math.ceil((outcome.until.getTime() - Date.now()) / 1000)),
            });
        }
        if (outcome.result === "INVALID") throw new AppError(401, "INVALID_PIN", "Invalid PIN");

        const { session, staff, ended } = outcome;
        await this.announceEnded(ended);
        logWithContext("info", "[PosSession] Unlocked", { terminalUuid: terminal.uuid, userUuid, posSessionUuid: session.uuid });
        MetricsService.increment("pos.unlock.success", 1);

        return {
            accessToken: signPosToken({
                userUuid,
                tenantUuid: session.tenantUuid,
                storeUuid: session.storeUuid,
                terminalUuid: session.terminalUuid,
                posSessionUuid: session.uuid,
                scope: "pos",
                tokenVersion: staff.user.tokenVersion,
            }, session.expiresAt),
            expiresAt: session.expiresAt,
            user: { userUuid, displayName: displayName(staff.user) },
            role: staff.role,
        };
    }

    static async lock(posSessionUuid: string) {
        await this.announceEnded(await this.endOpen(prisma, { uuid: posSessionUuid }));
    }

    // Ends the open sessions of a terminal or person, inside the caller's
    // transaction. Pass the result to announceEnded once it has committed.
    static async endOpen(
        client: Prisma.TransactionClient,
        which: { uuid: string } | { terminalUuid: string } | { userUuid: string }
    ): Promise<string[]> {
        // An undefined value would match every session there is
        if (Object.values(which).some((value) => !value)) throw new Error("POS_SESSION_FILTER_REQUIRED");
        const ended = await client.posSession.updateManyAndReturn({
            where: { ...which, endedAt: null },
            data: { endedAt: new Date() },
            select: { uuid: true },
        });
        return ended.map(({ uuid }) => uuid);
    }

    // Drops their live sockets (DashboardSocket)
    static async announceEnded(sessionUuids: string[]) {
        if (sessionUuids.length > 0) await EventBus.emit("POS_SESSIONS_ENDED", { sessionUuids });
    }
}
