import type { Request, Response } from "express";
import { findStoreInTenant } from "../../middlewares/auth.middleware.ts";
import { MenuService } from "../../services/menu/menu.service.ts";
import { PosSessionService } from "../../services/pos/PosSession.service.ts";
import { TerminalService } from "../../services/pos/Terminal.service.ts";
import { AppError } from "../../utils/AppError.ts";
import { clientIp } from "../../utils/clientIp.ts";

const SEES_EXPECTED = new Set(["SHIFT_SUPERVISOR", "MANAGER", "ADMIN"]);

const actorOf = (req: Request) => ({
    userUuid: req.user!.userUuid,
    tenantUserUuid: req.user!.globalRole === "SUPER_ADMIN" ? null : req.tenantUser!.uuid,
    ipAddress: clientIp(req),
    userAgent: req.get("user-agent") ?? "unknown",
});

// checkRole lets a super admin past without a tenant or a verified store
function tenantOf(req: Request) {
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    return req.tenant.uuid;
}
async function storeIn(req: Request, storeUuid: string) {
    const store = req.store ?? (await findStoreInTenant(req, storeUuid));
    if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
    return store.uuid;
}

export class PosController {
    // POST /api/pos/terminals  { storeUuid, name }
    static async registerTerminal(req: Request, res: Response) {
        const tenantUuid = tenantOf(req);
        const deviceId = req.get("x-device-id")?.trim();
        if (!deviceId || deviceId.length > 200) {
            throw new AppError(400, "DEVICE_ID_REQUIRED", "Send x-device-id to register this device");
        }
        const data = await TerminalService.register({
            tenantUuid,
            storeUuid: await storeIn(req, req.body.storeUuid),
            name: req.body.name,
            deviceId,
            actor: actorOf(req),
        });
        res.set("Cache-Control", "no-store");
        res.status(201).json({ success: true, data });
    }

    // GET /api/pos/terminals?storeUuid=
    static async listTerminals(req: Request, res: Response) {
        const tenantUuid = tenantOf(req);
        const terminals = await TerminalService.list(tenantUuid, await storeIn(req, String(req.query.storeUuid)));
        res.status(200).json({ success: true, data: { terminals } });
    }

    // POST /api/pos/terminals/:terminalUuid/revoke
    static async revokeTerminal(req: Request, res: Response) {
        const terminal = await TerminalService.revoke({
            tenantUuid: tenantOf(req),
            terminalUuid: String(req.params.terminalUuid),
            actor: actorOf(req),
        });
        res.status(200).json({ success: true, data: { terminal } });
    }

    // GET /api/pos/roster
    static async roster(req: Request, res: Response) {
        res.status(200).json({ success: true, data: { staff: await PosSessionService.roster(req.terminal!) } });
    }

    // POST /api/pos/unlock  { userUuid, pin }
    static async unlock(req: Request, res: Response) {
        const data = await PosSessionService.unlock({
            terminal: req.terminal!, userUuid: req.body.userUuid, pin: req.body.pin,
        });
        res.set("Cache-Control", "no-store");
        res.status(200).json({ success: true, data });
    }

    // POST /api/pos/lock
    static async lock(req: Request, res: Response) {
        await PosSessionService.lock(req.user!.posSessionUuid!);
        res.status(200).json({ success: true });
    }

    // GET /api/pos/catalog?storeUuid=  (If-None-Match: 304 when unchanged)
    static async catalog(req: Request, res: Response) {
        const { etag, build } = await MenuService.getPosCatalog({
            tenantUuid: req.tenant!.uuid,
            storeUuid: req.store!.uuid,
        });
        res.set({ ETag: etag, "Cache-Control": "private, no-cache" });
        // Compression may have weakened the tag the till was given
        const known = (req.get("if-none-match") ?? "").split(",").map((tag) => tag.trim().replace(/^W\//, ""));
        if (known.includes(etag)) {
            res.status(304).end();
            return;
        }
        res.status(200).json({ success: true, data: await build() });
    }

    // GET /api/pos/drawer
    static async drawer(req: Request, res: Response) {
        const drawer = await TerminalService.openDrawer({
            tenantUuid: req.tenant!.uuid,
            storeUuid: req.store!.uuid,
            terminalUuid: req.user!.terminalUuid!,
            includeExpected: req.access!.roles.some((role) => SEES_EXPECTED.has(role)),
        });
        res.set("Cache-Control", "no-store");
        res.status(200).json({ success: true, data: { drawer } });
    }
}
