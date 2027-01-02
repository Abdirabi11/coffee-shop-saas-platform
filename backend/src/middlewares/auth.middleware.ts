import type { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import prisma from "../config/prisma.ts"
import { AppError } from "../utils/AppError.ts";
import { verifyAccessToken } from "../utils/jwt.ts";
import type { AccessTokenPayload, PosTokenPayload } from "../types/auth.types.ts";
import { requireTenantContext } from "./requireTenantContext.middleware.ts";

export interface AuthRequest extends Request {
    user?: {
        userUuid: string;
        role: string;
        tenantUuid?: string;
        globalRole?: string;
        storeUuid?: string;
        tokenVersion: number;
    };
};

// Where a POS token works (docs/plan/ARCHITECTURE.md §4.3)
const POS_PATHS = [
    "/api/pos", "/api/order", "/api/cashier", "/api/staff",
    "/api/menu", "/api/kitchen", "/api/financial/receipts/order",
];

// Whole segments, so /api/orders doesn't pass as /api/order
function isPosPath(originalUrl: string) {
    const path = originalUrl.split("?", 1)[0];
    return POS_PATHS.some((allowed) => path === allowed || path.startsWith(`${allowed}/`));
}

export const authenticate = async (req: Request, _res: Response, next: NextFunction) => {
    const authHeader = req.headers.authorization;
    if (!authHeader?.startsWith("Bearer ")) {
        throw new AppError(401, "AUTH_REQUIRED", "Authentication required");
    }

    const user = await verifyAccess(authHeader.slice("Bearer ".length));
    if (user.scope === "pos" && !isPosPath(req.originalUrl)) {
        throw new AppError(403, "POS_SCOPE_FORBIDDEN", "A PIN sign-in can't be used here");
    }
    req.user = user;
    next();
};

// Who a token belongs to, checked against the database. The one check for
// HTTP (authenticate) and Socket.IO (DashboardSocket).
//
// Every way to fail has its own 401 code: clients refresh only on
// ACCESS_TOKEN_EXPIRED. A database error is not one of them. It goes to the
// error handler as a 500, so an outage doesn't sign anyone out.
export async function verifyAccess(token: string): Promise<NonNullable<Request["user"]>> {
    const payload = readAccessToken(token);

    const user = await prisma.user.findUnique({
        where: { uuid: payload.userUuid },
        select: { tokenVersion: true, isBanned: true, globalRole: true },
    });
    if (!user || user.isBanned) {
        throw new AppError(401, "ACCOUNT_BLOCKED", "Account blocked");
    }

    if ("scope" in payload) {
        if (payload.tokenVersion !== user.tokenVersion || !(await isPosSessionOpen(payload))) throw posSessionEnded();
        // No globalRole: without it no SUPER_ADMIN shortcut, here or in a
        // controller, can apply to someone who only typed a PIN
        return { ...payload, role: "STAFF" };
    }

    if (payload.tokenVersion !== user.tokenVersion) {
        throw new AppError(401, "TOKEN_REVOKED", "Token revoked");
    }
    // globalRole from the DB, not the token: it decides SUPER_ADMIN
    // access, and a demotion must apply without waiting for re-login
    return { ...payload, globalRole: user.globalRole };
}

const posSessionEnded = () => new AppError(401, "POS_SESSION_ENDED", "This till session has ended. Unlock it again.");

async function isPosSessionOpen(payload: PosTokenPayload) {
    const session = await prisma.posSession.findUnique({
        where: { uuid: payload.posSessionUuid },
        include: { terminal: { select: { revokedAt: true } } },
    });
    return !!session
        && !session.endedAt
        && session.expiresAt > new Date()
        && !session.terminal.revokedAt
        && session.userUuid === payload.userUuid
        && session.tenantUuid === payload.tenantUuid
        && session.storeUuid === payload.storeUuid
        && session.terminalUuid === payload.terminalUuid;
}

const isPosPayload = (payload: unknown): payload is PosTokenPayload =>
    typeof payload === "object" && payload !== null && "scope" in payload && payload.scope === "pos";

function readAccessToken(token: string): AccessTokenPayload | PosTokenPayload {
    try {
        const payload = verifyAccessToken(token);
        const complete = "scope" in payload
            ? isPosPayload(payload) && payload.posSessionUuid && payload.tenantUuid && payload.storeUuid && payload.terminalUuid
            : true;
        if (payload.userUuid && complete) return payload;
    } catch (error) {
        if (error instanceof jwt.TokenExpiredError) {
            // The signature was checked before the expiry. A POS token has
            // nothing to refresh with, so its client must not try.
            if (isPosPayload(jwt.decode(token))) throw posSessionEnded();
            throw new AppError(401, "ACCESS_TOKEN_EXPIRED", "Access token expired");
        }
    }
    throw new AppError(401, "ACCESS_TOKEN_INVALID", "Invalid access token");
}

// ── Authorization ───────────────────────────────────────────────────────────
// Roles come from verified records for the current tenant, never from the
// token's `role` claim. That claim is the user's globalRole, which says
// nothing about a tenant (invited staff are all "CUSTOMER" there) and stays
// the same when x-tenant-uuid switches tenants.
//
//   SUPER_ADMIN                  User.globalRole (read from the DB by authenticate)
//   OWNER                        Tenant.ownerUuid
//   TENANT_ADMIN, REGIONAL_MANAGER, STAFF
//                                TenantUser.role in the current tenant
//   CUSTOMER                     any active member of the current tenant
//   ADMIN, MANAGER, CASHIER, ... UserStore.role at the store in context
//
// OWNER and TENANT_ADMIN also count as ADMIN (tenant-wide), STORE_MANAGER as
// MANAGER.
//
// Two scopes, chosen per route:
//   authorize(...)       tenant scope: only tenant-level roles count. A store
//                        role (ADMIN/MANAGER/CASHIER at some store) never
//                        satisfies it, whatever storeUuid the request sends,
//                        so a store ADMIN can't pass a tenant-wide
//                        authorize("ADMIN") by naming their store.
//   authorizeStore(...)  store scope: tenant-level roles, plus the user's
//                        role at the store the request names. Only for routes
//                        whose handler acts on that same store.
// authorizeAt / authorizeOrder / checkRole are store scope with the store
// taken from the resource being acted on. In store scope the store must
// belong to the current tenant and the user must be actively assigned to it.
//
// A POS token (PIN unlock) carries the store role at its own store and nothing
// else: no OWNER, TENANT_ADMIN or SUPER_ADMIN, no tenant scope, and any other
// store answers 404.

type RoleList = Array<string | string[]>;
export type StoreResolver = (req: Request) => Promise<string | null | undefined> | string | null | undefined;

const TENANT_STAFF_ROLES = new Set(["OWNER", "TENANT_ADMIN", "ADMIN", "REGIONAL_MANAGER"]);
const STORE_ROLE_ALIASES: Record<string, string[]> = { STORE_MANAGER: ["MANAGER"] };

// authorize("A", "B") and authorize(["A", "B"]) both work; routes use both
export const flattenRoles = (roles: RoleList) => roles.flat();

const stringParam = (value: unknown) => (typeof value === "string" && value.length > 0 ? value : undefined);

// The store a request names: route param first, then query, then body
export const storeFromRequest: StoreResolver = (req) =>
    stringParam(req.params?.storeUuid) ?? stringParam(req.query?.storeUuid) ?? stringParam(req.body?.storeUuid);

// Resolvers for routes that act on a resource: the store is the resource's
// own store (looked up within the current tenant), not whatever the client
// sends. null means the resource isn't in this tenant.
export const storeOf = {
    order: (param = "orderUuid", from: "params" | "body" = "params"): StoreResolver => async (req) => {
        const uuid = stringParam(from === "params" ? req.params?.[param] : req.body?.[param]);
        if (!uuid || !req.tenant) return null;
        const order = await prisma.order.findFirst({
            where: { uuid, tenantUuid: req.tenant.uuid },
            select: { storeUuid: true },
        });
        return order?.storeUuid ?? null;
    },
    payment: (param = "paymentUuid"): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const payment = await prisma.payment.findFirst({
            where: { uuid, tenantUuid: req.tenant.uuid },
            select: { storeUuid: true },
        });
        return payment?.storeUuid ?? null;
    },
    // CashDrop has no tenantUuid: its tenant is its drawer's
    cashDrop: (param = "cashDropUuid"): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const drop = await prisma.cashDrop.findFirst({
            where: { uuid, cashDrawer: { tenantUuid: req.tenant.uuid } },
            select: { cashDrawer: { select: { storeUuid: true } } },
        });
        return drop?.cashDrawer.storeUuid ?? null;
    },
    // ShiftSwapRequest has no tenant/store columns: they're its shift's
    shiftSwap: (param = "swapRequestUuid"): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const swap = await prisma.shiftSwapRequest.findFirst({
            where: { uuid, shift: { tenantUuid: req.tenant.uuid } },
            select: { shift: { select: { storeUuid: true } } },
        });
        return swap?.shift.storeUuid ?? null;
    },
    // BreakViolation has no tenantUuid: its tenant is its store's
    breakViolation: (param = "violationUuid"): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const violation = await prisma.breakViolation.findFirst({
            where: { uuid, store: { tenantUuid: req.tenant.uuid } },
            select: { storeUuid: true },
        });
        return violation?.storeUuid ?? null;
    },
    // Option has no tenant/store columns: they're its option group's
    option: (param = "optionUuid"): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const option = await prisma.option.findFirst({
            where: { uuid, optionGroup: { tenantUuid: req.tenant.uuid } },
            select: { optionGroup: { select: { storeUuid: true } } },
        });
        return option?.optionGroup.storeUuid ?? null;
    },
    // Any tenant-scoped model with uuid/tenantUuid/storeUuid columns
    record: (
        model:
            | "cashDrawer" | "dailyReconciliation" | "product" | "category" | "optionGroup"
            | "shift" | "timeEntry" | "staffApprovalRequest" | "tipPool" | "refund" | "terminal",
        param: string
    ): StoreResolver => async (req) => {
        const uuid = stringParam(req.params?.[param]);
        if (!uuid || !req.tenant) return null;
        const row = await (prisma[model] as any).findFirst({
            where: { uuid, tenantUuid: req.tenant.uuid },
            select: { storeUuid: true },
        });
        return row?.storeUuid ?? null;
    },
};

// Make sure req.tenant / req.tenantUser are set and verified, running
// requireTenantContext if the router didn't. Resolves false if it already
// answered the request (no access, suspended tenant, ...).
export async function ensureTenantContext(req: Request, res: Response): Promise<boolean> {
    if (req.tenant !== undefined) return true;
    return runMiddleware(requireTenantContext, req, res);
}

// The store if it belongs to the current tenant, else null
export async function findStoreInTenant(req: Request, storeUuid: string) {
    return prisma.store.findFirst({
        where: { uuid: storeUuid, tenantUuid: req.tenant!.uuid },
        select: { uuid: true, name: true },
    });
}

// The store checkRole verified. It lets super admins past without looking one
// up, so theirs is the store the request names, in the tenant they named.
export async function requestStoreUuid(req: Request): Promise<string> {
    if (req.store) return req.store.uuid;
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    const named = await storeFromRequest(req);
    const store = named ? await findStoreInTenant(req, named) : null;
    if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");
    return store.uuid;
}

// Run a middleware inline; resolves true if it called next(), false if it
// answered the request itself
function runMiddleware(
    mw: (req: Request, res: Response, next: NextFunction) => unknown,
    req: Request,
    res: Response
): Promise<boolean> {
    return new Promise((resolve, reject) => {
        Promise.resolve(mw(req, res, (err?: unknown) => (err ? reject(err) : resolve(true))))
            .then(() => resolve(false), reject);
    });
}

// True when a POS token is used on a store other than its own
export const isOutsidePosStore = (req: Request, storeUuid: string) =>
    req.user?.scope === "pos" && req.user.storeUuid !== storeUuid;

// Tenant-level roles, plus store-level roles when storeUuid is given.
// Requires req.tenant / req.tenantUser (requireTenantContext). `staff` means
// more than plain membership: a tenant-level staff role or an assignment at
// the store (StoreRole STAFF shares its name with TenantRole STAFF, which
// customers also have, so the role names alone can't tell).
export async function resolveRoles(req: Request, storeUuid?: string): Promise<{ roles: Set<string>; staff: boolean }> {
    if (req.user!.scope === "pos") return resolvePosRoles(req, storeUuid);

    const roles = new Set<string>(["CUSTOMER"]);
    let assigned = false;
    if (req.tenantUser?.role) roles.add(req.tenantUser.role);
    if (req.tenant?.ownerUuid === req.user!.userUuid) roles.add("OWNER");
    if (roles.has("OWNER") || roles.has("TENANT_ADMIN")) {
        roles.add("TENANT_ADMIN");
        roles.add("ADMIN");
    }

    if (storeUuid && req.tenant) {
        const assignment = await prisma.userStore.findFirst({
            where: { userUuid: req.user!.userUuid, storeUuid, tenantUuid: req.tenant.uuid, isActive: true },
            select: { role: true },
        });
        if (assignment) {
            assigned = true;
            roles.add(assignment.role);
            for (const alias of STORE_ROLE_ALIASES[assignment.role] ?? []) roles.add(alias);
            req.storeRole = assignment.role;
        }
    }
    return { roles, staff: assigned || [...roles].some((r) => TENANT_STAFF_ROLES.has(r)) };
}

// The role at the token's store. CUSTOMER comes with it, as for any member:
// some order routes list it, and supervisors reach them through it.
async function resolvePosRoles(req: Request, storeUuid?: string): Promise<{ roles: Set<string>; staff: boolean }> {
    const none = { roles: new Set<string>(), staff: false };
    if (!storeUuid || !req.tenant || isOutsidePosStore(req, storeUuid)) return none;

    const assignment = await prisma.userStore.findFirst({
        where: { userUuid: req.user!.userUuid, storeUuid, tenantUuid: req.tenant.uuid, isActive: true },
        select: { role: true },
    });
    if (!assignment) return none;
    req.storeRole = assignment.role;
    return {
        roles: new Set(["CUSTOMER", assignment.role, ...(STORE_ROLE_ALIASES[assignment.role] ?? [])]),
        staff: true,
    };
}

type AccessOutcome = { ok: true } | { ok: false; status: number; body: Record<string, string> };

async function checkAccess(
    req: Request,
    res: Response,
    allowed: string[],
    store: StoreRule
): Promise<AccessOutcome | null> {
    if (!req.user) return { ok: false, status: 401, body: { message: "Unauthorized" } };

    if (req.user.globalRole === "SUPER_ADMIN") {
        req.access = { roles: ["SUPER_ADMIN"], staff: true };
        return { ok: true };
    }

    // Routers that skip requireTenantContext still get a verified tenant
    if (req.tenant === undefined && !(await runMiddleware(requireTenantContext, req, res))) {
        return null; // requireTenantContext already answered
    }
    if (!req.tenant || !req.tenantUser) {
        return { ok: false, status: 403, body: { message: "Forbidden", error: "NO_TENANT_ACCESS" } };
    }

    const storeUuid = stringParam(await store.resolve(req));
    if (!storeUuid && store.whenMissing === "400") {
        return { ok: false, status: 400, body: { error: "MISSING_STORE_CONTEXT", message: "Store context is required" } };
    }
    if (!storeUuid && store.whenMissing === "404") {
        return { ok: false, status: 404, body: { error: "NOT_FOUND", message: "Resource not found" } };
    }
    if (storeUuid) {
        const verified = await prisma.store.findFirst({
            where: { uuid: storeUuid, tenantUuid: req.tenant.uuid },
            select: { uuid: true, name: true },
        });
        // Same answer for "other tenant's store", "no such store" and a store
        // that isn't the POS token's
        if (!verified || isOutsidePosStore(req, storeUuid)) return { ok: false, status: 404, body: { error: "STORE_NOT_FOUND", message: "Store not found" } };
        req.store = verified;
    }

    const { roles, staff } = await resolveRoles(req, storeUuid);
    req.access = { roles: [...roles], staff };

    if (!allowed.some((role) => roles.has(role))) {
        return { ok: false, status: 403, body: { message: "Forbidden", error: "INSUFFICIENT_ROLE" } };
    }
    return { ok: true };
}

// Where the store comes from, and what a missing one means: "optional"
// (tenant-level roles only), "400" (client must name a store) or "404" (the
// resource the store comes from isn't in this tenant)
export type StoreRule = { resolve: StoreResolver; whenMissing: "optional" | "400" | "404" };

export function accessMiddleware(allowed: string[], store: StoreRule) {
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            const outcome = await checkAccess(req, res, allowed, store);
            if (!outcome) return;
            if (!outcome.ok) return res.status(outcome.status).json(outcome.body);
            next();
        } catch (error: any) {
            console.error("[authorize] Error:", error.message);
            return res.status(500).json({ error: "INTERNAL_ERROR", message: "Authorization failed" });
        }
    };
}

// Tenant scope: allow if the user holds any of the roles at tenant level.
// Store roles are never consulted (no store is resolved at all).
export const authorize = (...allowedRoles: RoleList) =>
    accessMiddleware(flattenRoles(allowedRoles), { resolve: () => undefined, whenMissing: "optional" });

// Store scope: also allow the user's role at the store the request names
// (route param, then query, then body; it must belong to the tenant). Use
// only where the handler reads/writes that same store and nothing wider.
export const authorizeStore = (...allowedRoles: RoleList) =>
    accessMiddleware(flattenRoles(allowedRoles), { resolve: storeFromRequest, whenMissing: "optional" });

// Same, with the store taken from a resolver, e.g. the store of the order or
// payment being acted on. 404 if that resource isn't in the tenant.
export const authorizeAt = (storeFrom: StoreResolver, ...allowedRoles: RoleList) =>
    accessMiddleware(flattenRoles(allowedRoles), { resolve: storeFrom, whenMissing: "404" });

// For routes on a single order. Staff roles are checked at the order's own
// store; CUSTOMER (if allowed) only passes for the customer who placed it.
export const authorizeOrder = (...allowedRoles: RoleList) => {
    const allowed = flattenRoles(allowedRoles);
    const staffRoles = allowed.filter((r) => r !== "CUSTOMER");
    return async (req: Request, res: Response, next: NextFunction) => {
        try {
            if (req.user?.globalRole === "SUPER_ADMIN") {
                req.access = { roles: ["SUPER_ADMIN"], staff: true };
                return next();
            }
            if (req.tenant === undefined && !(await runMiddleware(requireTenantContext, req, res))) return;
            if (!req.user || !req.tenant || !req.tenantUser) {
                return res.status(403).json({ message: "Forbidden", error: "NO_TENANT_ACCESS" });
            }

            const order = await prisma.order.findFirst({
                where: { uuid: stringParam(req.params?.orderUuid) ?? "", tenantUuid: req.tenant.uuid },
                select: { storeUuid: true, tenantUserUuid: true },
            });
            if (!order || isOutsidePosStore(req, order.storeUuid)) return res.status(404).json({ error: "ORDER_NOT_FOUND", message: "Order not found" });

            const { roles, staff } = await resolveRoles(req, order.storeUuid);
            req.access = { roles: [...roles], staff };

            if (staffRoles.some((role) => roles.has(role))) return next();
            if (allowed.includes("CUSTOMER") && order.tenantUserUuid === req.tenantUser.uuid) {
                req.access.staff = false; // acting as the order's customer
                return next();
            }
            return res.status(403).json({ error: "FORBIDDEN", message: "You don't have access to this order" });
        } catch (error: any) {
            console.error("[authorizeOrder] Error:", error.message);
            return res.status(500).json({ error: "INTERNAL_ERROR", message: "Authorization failed" });
        }
    };
};

export const requireStoreContext = (
    req: AuthRequest,
    res: Response,
    next: NextFunction
  ) => {
    if (!req.user?.storeUuid) {
      return res.status(400).json({ message: "Store context required" });
    }
    next();
};

export const require2FA= async(req: AuthRequest, res: Response, next: NextFunction)=>{
    if (!req.user) {
        return res.status(401).json({ message: "Unauthenticated" });
    };

    const record= await prisma.admin2FA.findUnique({
        where: { userUuid: req.user!.userUuid },
    });

    if (!record?.enabled) {
        return res.status(403).json({ message: "2FA required" });
    };
    
    next();
};

export const requireStoreAccess =
  (storeParam = "storeUuid") =>
  async (req: AuthRequest, res: Response, next: NextFunction) => {
    const storeUuid = req.params[storeParam];

    const access = await prisma.userStore.findFirst({
      where: {
        userUuid: req.user!.userUuid,
        storeUuid,
        isActive: true,
      },
    });

    if (!access) {
      return res.status(403).json({ message: "Store access denied" });
    }

    next();
};

export const enforceStoreLimit = async (req: AuthRequest, res: Response, next: NextFunction) => {
    const tenantUuid= req.user!.tenantUuid;

    const tenant= await prisma.tenant.findUnique({
        where: {uuid: tenantUuid},
        include: {
            stores: true,
            subscription: { include: { plan: true } },
        }
    });

    if (!tenant?.subscription?.plan) {
        return res.status(403).json({ message: "No active subscription" });
    };

    if (tenant.stores.length >= tenant.maxStores) {
        return res.status(403).json({ message: "Store limit reached" });
    };

    next();
};
