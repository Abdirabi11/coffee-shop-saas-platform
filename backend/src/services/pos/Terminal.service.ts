import crypto from "node:crypto";
import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts";
import { AppError } from "../../utils/AppError.ts";
import { CashDrawerService } from "../staff/CashDrawer.service.ts";
import { PosSessionService } from "./PosSession.service.ts";

type Actor = {
    userUuid: string;
    tenantUserUuid: string | null; // null for a super admin, who has no membership
    ipAddress: string;
    userAgent: string;
};

const LAST_SEEN_MS = 60 * 1000;
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest();

// Everything but secretHash
const PUBLIC_FIELDS = {
    uuid: true, storeUuid: true, name: true, deviceId: true,
    registeredBy: true, lastSeenAt: true, revokedAt: true, createdAt: true,
} satisfies Prisma.TerminalSelect;

export class TerminalService {
    // The secret is returned here and never again; only its hash is kept
    static async register(input: { tenantUuid: string; storeUuid: string; name: string; deviceId: string; actor: Actor }) {
        const terminalSecret = crypto.randomBytes(32).toString("hex");
        const terminal = await prisma.$transaction(async (tx) => {
            const created = await tx.terminal.create({
                data: {
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    name: input.name,
                    deviceId: input.deviceId,
                    secretHash: sha256(terminalSecret).toString("hex"),
                    registeredBy: input.actor.userUuid,
                },
                select: PUBLIC_FIELDS,
            });
            await this.audit(tx, "TERMINAL_REGISTERED", input.tenantUuid, created, input.actor);
            return created;
        });
        return { terminal, terminalSecret };
    }

    static async list(tenantUuid: string, storeUuid: string) {
        return prisma.terminal.findMany({
            where: { tenantUuid, storeUuid },
            select: PUBLIC_FIELDS,
            orderBy: { createdAt: "desc" },
        });
    }

    // For good: a found tablet is registered again. Repeating it changes nothing.
    static async revoke(input: { tenantUuid: string; terminalUuid: string; actor: Actor }) {
        const { terminal, ended } = await prisma.$transaction(async (tx) => {
            const { count } = await tx.terminal.updateMany({
                where: { uuid: input.terminalUuid, tenantUuid: input.tenantUuid, revokedAt: null },
                data: { revokedAt: new Date(), revokedBy: input.actor.userUuid },
            });
            const terminal = await tx.terminal.findFirst({
                where: { uuid: input.terminalUuid, tenantUuid: input.tenantUuid },
                select: PUBLIC_FIELDS,
            });
            if (!terminal) throw new AppError(404, "TERMINAL_NOT_FOUND", "Terminal not found");
            if (count === 0) return { terminal, ended: [] };

            await this.audit(tx, "TERMINAL_REVOKED", input.tenantUuid, terminal, input.actor);
            return { terminal, ended: await PosSessionService.endOpen(tx, { terminalUuid: terminal.uuid }) };
        });
        await PosSessionService.announceEnded(ended);
        return terminal;
    }

    // The terminal these credentials belong to, or null
    static async authenticate(terminalUuid: string, secret: string) {
        const terminal = await prisma.terminal.findUnique({ where: { uuid: terminalUuid } });
        // Always the length of a sha256, whatever was sent
        const matches = crypto.timingSafeEqual(
            terminal ? Buffer.from(terminal.secretHash, "hex") : Buffer.alloc(32),
            sha256(secret)
        );
        if (!terminal || !matches || terminal.revokedAt) return null;

        const stale = new Date(Date.now() - LAST_SEEN_MS);
        if (!terminal.lastSeenAt || terminal.lastSeenAt < stale) {
            await prisma.terminal.updateMany({
                where: { uuid: terminal.uuid, OR: [{ lastSeenAt: null }, { lastSeenAt: { lt: stale } }] },
                data: { lastSeenAt: new Date() },
            });
        }
        return { uuid: terminal.uuid, tenantUuid: terminal.tenantUuid, storeUuid: terminal.storeUuid, name: terminal.name };
    }

    // The drawer open at this terminal, whoever opened it. What it should
    // hold is only for supervisors: a cashier counts it blind.
    static async openDrawer(input: { tenantUuid: string; storeUuid: string; terminalUuid: string; includeExpected: boolean }) {
        const drawer = await prisma.cashDrawer.findFirst({
            where: {
                tenantUuid: input.tenantUuid, storeUuid: input.storeUuid,
                terminalId: input.terminalUuid, status: "OPEN",
            },
            // The one a cashier payment picks
            orderBy: { openedAt: "asc" },
            include: { cashDrops: true },
        });
        if (!drawer) return null;

        const { uuid, storeUuid, terminalId, drawerNumber, status, userUuid, openedAt, startingCash } = drawer;
        const base = { uuid, storeUuid, terminalId, drawerNumber, status, userUuid, openedAt, startingCash };
        if (!input.includeExpected) return base;

        const { expectedCash } = await CashDrawerService.expectedTotals(prisma, drawer);
        return { ...base, expectedCash, expectedCard: drawer.expectedCard };
    }

    private static async audit(
        tx: Prisma.TransactionClient,
        action: string,
        tenantUuid: string,
        terminal: { uuid: string; storeUuid: string; name: string; deviceId: string },
        actor: Actor
    ) {
        await tx.auditLog.create({
            data: {
                tenantUuid,
                storeUuid: terminal.storeUuid,
                actorUuid: actor.tenantUserUuid,
                userUuid: actor.userUuid,
                performedBy: actor.userUuid,
                action,
                category: "SECURITY",
                entityType: "TERMINAL",
                entityUuid: terminal.uuid,
                targetType: "TERMINAL",
                targetUuid: terminal.uuid,
                targetName: terminal.name,
                metadata: { deviceId: terminal.deviceId },
                ipAddress: actor.ipAddress,
                userAgent: actor.userAgent,
            },
        });
    }
}
