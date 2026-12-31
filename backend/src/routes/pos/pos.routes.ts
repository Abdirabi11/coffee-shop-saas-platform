import express, { type RequestHandler } from "express";
import { StoreRole } from "@prisma/client";
import { z } from "zod";
import { PosController } from "../../controllers/pos/Pos.controller.ts";
import { authenticate, storeOf } from "../../middlewares/auth.middleware.ts";
import { checkRole } from "../../middlewares/checkRole.middleware.ts";
import { rateLimitByIP } from "../../middlewares/menu/Ratelimitbyip.middleware.ts";
import { requireTenantContext } from "../../middlewares/requireTenantContext.middleware.ts";
import { terminalAuth, unlockRateLimit } from "../../middlewares/terminalAuth.middleware.ts";
import { validateZod } from "../../middlewares/validateZod.ts";
import { AppError } from "../../utils/AppError.ts";

const router = express.Router();

// ADMIN covers owners and tenant admins, MANAGER covers STORE_MANAGER
const MANAGERS = ["MANAGER", "ADMIN"];

const registerBody = z.object({ storeUuid: z.string().uuid(), name: z.string().trim().min(1).max(80) });
const listQuery = z.object({ storeUuid: z.string().uuid() });
const unlockBody = z.object({ userUuid: z.string().min(1).max(64), pin: z.string().min(1).max(12) });

// ── Terminals: a normal sign-in, never a PIN ────────────────────────────────

const fullLogin: RequestHandler = (req, _res, next) => {
    if (req.user?.scope === "pos") {
        throw new AppError(403, "POS_SCOPE_FORBIDDEN", "Sign in with your account to manage terminals");
    }
    next();
};
const signedIn = [authenticate, fullLogin, requireTenantContext];

router.post("/terminals", ...signedIn, validateZod(registerBody), checkRole(MANAGERS), PosController.registerTerminal);
router.get("/terminals", ...signedIn, validateZod(listQuery, "query"), checkRole(MANAGERS), PosController.listTerminals);
router.post(
    "/terminals/:terminalUuid/revoke",
    ...signedIn,
    checkRole(MANAGERS, storeOf.record("terminal", "terminalUuid")),
    PosController.revokeTerminal
);

// ── Locked till: the terminal's own credentials ─────────────────────────────

router.get("/roster", terminalAuth, PosController.roster);
router.post(
    "/unlock",
    rateLimitByIP({ points: 300, duration: 60 }), // every till of a store may share one address
    terminalAuth,
    unlockRateLimit,
    validateZod(unlockBody),
    PosController.unlock
);

// ── Unlocked till: a POS token ──────────────────────────────────────────────

const posToken: RequestHandler = (req, _res, next) => {
    if (req.user?.scope !== "pos") throw new AppError(403, "POS_SCOPE_REQUIRED", "Unlock the till first");
    next();
};

// No tenant check: a till can always be locked
router.post("/lock", authenticate, posToken, PosController.lock);
// Any store role, at the token's own store
const atTheTill = [
    authenticate,
    posToken,
    requireTenantContext,
    checkRole(Object.values(StoreRole), (req) => req.user!.storeUuid),
];
router.get("/drawer", ...atTheTill, PosController.drawer);
// requireTenantContext answers 404 for a storeUuid other than the token's
router.get("/catalog", ...atTheTill, validateZod(listQuery, "query"), PosController.catalog);

export default router;
