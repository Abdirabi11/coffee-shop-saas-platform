// LOCAL ERROR CONTRACT CHECKS
// Every error response has one shape:
//   { success: false, error: { code, message, details? }, requestId }
//
// 1. each legacy body shape through toErrorEnvelope
// 2. environment parsing
// 3. body-parser errors, authenticate's codes, and the idempotency middleware,
//    over HTTP
// 4. a sweep over real routes: no token, bad token, bad body
//
// The routers are mounted in a throwaway Express app in server.ts order.
// Importing server.ts would start its scheduled jobs.
//
//   npx tsx scripts/test-contract-errors.ts
//
// Exits non-zero if any check fails. Local databases only. Leaves one user and
// one tenant behind, tagged with the run id.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import type { Request } from "express";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();

process.env.LOG_LEVEL ??= "fatal";
// Lets one check make user lookups fail as if the database were down
let databaseDown = false;
const client = new PrismaClient({ log: [] });
(globalThis as any).prisma = new Proxy(client, {
    get(target, key) {
        if (key === "user" && databaseDown) {
            return { findUnique: async () => { throw new Error("connect ECONNREFUSED db.internal"); } };
        }
        return Reflect.get(target, key);
    },
});

const { default: express } = await import("express");
const { default: jwt } = await import("jsonwebtoken");
const { z } = await import("zod");
const { default: prisma } = await import("../src/config/prisma.ts");
const { env, parseEnv } = await import("../src/config/env.ts");
const { AppError } = await import("../src/utils/AppError.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope, toErrorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { notFoundHandler, errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { requestIdMiddleware } = await import("../src/middlewares/requestId.middleware.ts");
const { rawBodyParser } = await import("../src/middlewares/rawBodyParser.middleware.ts");
const { sanitizeInput } = await import("../src/middlewares/sanitization.middleware.ts");
const { authenticate } = await import("../src/middlewares/auth.middleware.ts");
const { idempotencyMiddleware } = await import("../src/middlewares/idempotency.middleware.ts");
const mounts = [
    ["/api", (await import("../src/routes/auth/auth.routes.ts")).default],
    ["/api/store", (await import("../src/routes/store/store.routes.ts")).default],
    ["/api/tenant", (await import("../src/routes/tenant/tenant.routes.ts")).default],
    ["/api/invitations", (await import("../src/routes/tenant/invitation.routes.ts")).default],
    ["/api/admin/menu", (await import("../src/routes/menu/menuAdmin.routes.ts")).default],
    ["/api/staff", (await import("../src/routes/staff/staff.routes.ts")).default],
    ["/api/order", (await import("../src/routes/order/order.routes.ts")).default],
    ["/api/payments", (await import("../src/routes/payment/Payment.routes.ts")).default],
    ["/api/cashier", (await import("../src/routes/payment/CashierPayment.routes.ts")).default],
    ["/api/financial", (await import("../src/routes/payment/Financial.routes.ts")).default],
    ["/api/dashboards/tenant", (await import("../src/routes/dashboards/tenant.routes.ts")).default],
    ["/api/admin/dashboard", (await import("../src/routes/dashboards/superadmin.routes.ts")).default],
    ["/api/admin/analytics", (await import("../src/routes/superAdmin/superAdminAnalytics.routes.ts")).default],
    ["/api/admin/platform", (await import("../src/routes/superAdmin/superAdmin.routes.ts")).default],
    ["/api/webhooks", (await import("../src/routes/webhooks/webhook.routes.ts")).default],
    ["/api/admin/webhooks", (await import("../src/routes/webhooks/webhookAdmin.routes.ts")).default],
    ["/api", (await import("../src/routes/auth/security.routes.ts")).default],
    ["/api/plans", (await import("../src/routes/billing/plan.routes.ts")).default],
    ["/api/subscriptions", (await import("../src/routes/billing/subscription.routes.ts")).default],
] as const;

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

function legacyShapes() {
    console.log("\nLegacy shapes");
    const convert = (status: number, body: unknown, isProduction = false) =>
        toErrorEnvelope(status, body, { requestId: "r1", isProduction }) as any;
    // [label, status, body, expected error object]
    const cases: Array<[string, number, unknown, object]> = [
        ["code only", 400, { success: false, error: "TENANT_REQUIRED" }, { code: "TENANT_REQUIRED", message: "Tenant required" }],
        ["code and message", 404, { error: "STORE_NOT_FOUND", message: "Store not found" }, { code: "STORE_NOT_FOUND", message: "Store not found" }],
        ["sentence", 400, { error: "paymentUuid required" }, { code: "BAD_REQUEST", message: "paymentUuid required" }],
        ["sentence and message", 409, { error: "Not possible", message: "why" }, { code: "CONFLICT", message: "Not possible", details: { message: "why" } }],
        ["code with a detail", 409, { error: "ORDER_NOT_PAYABLE: CANCELLED" }, { code: "ORDER_NOT_PAYABLE", message: "Order not payable: CANCELLED" }],
        ["message only, 401", 401, { message: "Unauthorized" }, { code: "UNAUTHENTICATED", message: "Unauthorized" }],
        ["message only, 403", 403, { message: "Forbidden" }, { code: "FORBIDDEN", message: "Forbidden" }],
        ["message only, 404", 404, { message: "Gone" }, { code: "NOT_FOUND", message: "Gone" }],
        ["message only, 409", 409, { message: "Clash" }, { code: "CONFLICT", message: "Clash" }],
        ["message only, 429", 429, { message: "Slow down" }, { code: "RATE_LIMITED", message: "Slow down" }],
        ["message only, 503", 503, { message: "Down" }, { code: "INTERNAL_ERROR", message: "Down" }],
        ["retryAfter", 429, { error: "RATE_LIMIT", message: "Wait", retryAfter: 30 }, { code: "RATE_LIMIT", message: "Wait", details: { retryAfter: 30 } }],
        ["errors", 400, { error: "ORDER_INVALID", message: "Bad", errors: ["a", "b"] }, { code: "ORDER_INVALID", message: "Bad", details: ["a", "b"] }],
        ["details kept", 400, { error: "VALIDATION_ERROR", message: "Bad", details: [{ field: "a", message: "m" }] }, { code: "VALIDATION_ERROR", message: "Bad", details: [{ field: "a", message: "m" }] }],
        ["details and an extra", 403, { error: "PLAN_LIMIT", message: "Bad", details: { limit: 3 }, upgrade: true }, { code: "PLAN_LIMIT", message: "Bad", details: { upgrade: true, limit: 3 } }],
        ["empty body", 404, undefined, { code: "NOT_FOUND", message: "Not found" }],
    ];
    for (const [label, status, body, error] of cases) {
        check(label, JSON.stringify(convert(status, body)), JSON.stringify({ success: false, error, requestId: "r1" }));
    }

    const parsed = z.object({ amount: z.number(), items: z.array(z.object({ qty: z.number() })) }).safeParse({ amount: "x", items: [{}] });
    const fields = (details: any) => details.map((d: any) => `${d.field}:${typeof d.message}`).join();
    check("Zod .format() flattened", fields(convert(400, { error: "VALIDATION_ERROR", details: parsed.error!.format() }).error.details), "amount:string,items.0.qty:string");
    check("raw Zod issues flattened", fields(convert(400, { error: "VALIDATION_ERROR", details: parsed.error!.issues }).error.details), "amount:string,items.0.qty:string");

    const once = convert(400, { error: "X_Y", message: "m", retryAfter: 1 });
    check("converting twice changes nothing", JSON.stringify(convert(400, once)), JSON.stringify(once));

    const secret = "connect ECONNREFUSED db.internal";
    for (const [label, body] of [["sentence", { error: secret }], ["message", { error: "QUERY_FAILED", message: secret, details: secret }], ["envelope", { success: false, error: { code: "A", message: secret } }]] as const) {
        check(`production 500 hides the ${label}`, JSON.stringify(convert(500, body, true)).includes("ECONNREFUSED"), false);
    }
    check("production 400 keeps its message", convert(400, { error: "Bad name" }, true).error.message, "Bad name");
}

function environment() {
    console.log("\nEnvironment");
    const good = {
        DATABASE_URL: "postgresql://u:p@localhost/db", ACCESS_TOKEN_SECRET: "a", REFRESH_TOKEN_SECRET: "b",
        UPSTASH_REDIS_REST_URL: "https://redis.test", UPSTASH_REDIS_REST_TOKEN: "t", STRIPE_SECRET_KEY: "sk",
    };
    const problems = (vars: Record<string, string | undefined>) => {
        try {
            parseEnv(vars);
            return "none";
        } catch (error: any) {
            return error.message.split("\n").slice(1).map((line: string) => line.trim().split(" ")[0]).sort().join();
        }
    };
    check("nothing set", problems({}), Object.keys(good).sort().join());
    check("empty counts as missing", problems({ ...good, DATABASE_URL: "" }), "DATABASE_URL");
    check("minimum", problems(good), "none");
    check("invalid values", problems({ ...good, PORT: "http", RUN_JOBS: "no", CORS_ORIGINS: "*", API_PUBLIC_URL: "api.test", NODE_ENV: "prod" }), "API_PUBLIC_URL,CORS_ORIGINS,NODE_ENV,PORT,RUN_JOBS");
    check("production needs more", problems({ ...good, NODE_ENV: "production" }), "API_PUBLIC_URL,APP_URL,STRIPE_WEBHOOK_SECRET");
    let message = "";
    try { parseEnv({ ...good, UPSTASH_REDIS_REST_URL: "hunter2" }); } catch (error: any) { message = error.message; }
    check("values are never printed", message.includes("UPSTASH_REDIS_REST_URL") && !message.includes("hunter2"), true);
    check("defaults", JSON.stringify([parseEnv(good).PORT, parseEnv(good).RUN_JOBS, parseEnv(good).CORS_ORIGINS, parseEnv(good).API_PUBLIC_URL]), '[5004,true,[],"http://localhost:5004"]');
    check("RUN_JOBS=false", parseEnv({ ...good, RUN_JOBS: "false" }).RUN_JOBS, false);
    check("origins list", parseEnv({ ...good, CORS_ORIGINS: "http://a.test:1/, https://b.test" }).CORS_ORIGINS.join(), "http://a.test:1,https://b.test");
    const old = parseEnv({ ...good, CORS_ORIGIN: "http://a.test" });
    check("CORS_ORIGIN fallback, flagged", `${old.CORS_ORIGINS} ${old.usesDeprecatedCorsOrigin}`, "http://a.test true");
}

type Reply = { status: number; body: any };
let base = "";
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;
async function call(method: string, path: string, headers: Record<string, string> = {}, body?: string): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
        method,
        // Its own address each time, out of reach of the per-IP limiters
        headers: { "x-forwarded-for": randomIp(), "x-request-id": "rid-1", ...(body !== undefined && { "content-type": "application/json" }), ...headers },
        body,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code}`;

// What's wrong with an error response, or "ok"
function envelopeProblem({ status, body }: Reply): string {
    if (status < 400) return `status ${status}`;
    if (body?.success !== false) return "success is not false";
    if (!/^[A-Z][A-Z0-9_]*$/.test(body.error?.code ?? "")) return `code ${body.error?.code}`;
    if (typeof body.error.message !== "string" || !body.error.message) return "no message";
    if (body.requestId !== "rid-1") return `requestId ${body.requestId}`;
    const extra = [...Object.keys(body), ...Object.keys(body.error)].filter((k) => !["success", "error", "requestId", "code", "message", "details"].includes(k));
    return extra.length ? `extra keys ${extra}` : "ok";
}

async function main() {
    const dbHost = new URL(env.DATABASE_URL).hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }
    legacyShapes();
    environment();

    const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
    const user = await prisma.user.create({
        data: { phoneNumber: `+1777${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: "Contract", lastName: runId, globalRole: "ADMIN", isVerified: true },
    });
    const tenant = await prisma.tenant.create({ data: { name: `Contract ${runId}`, slug: `contract-${runId}`, email: `c-${runId}@contract.test`, ownerUuid: user.uuid } });
    await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: user.uuid, slug: `contract-${runId}`, role: "TENANT_ADMIN" } });

    // Stands in for a money endpoint; `mode` picks how it answers
    let runs = 0;
    let finishSlow = () => {};
    const money = async (req: Request, res: any) => {
        runs++;
        const { mode } = req.body;
        if (mode === "slow") await new Promise<void>((resolve) => { finishSlow = resolve; });
        if (mode === "throw") throw new AppError(409, "ALREADY_PAID", "Already paid");
        if (mode === "text") return res.send("done");
        const status = { fail: 500, limited: 429, refuse: 400 }[mode as string] ?? 201;
        res.status(status).json(status < 400 ? { success: true, run: runs } : { error: "NOPE", message: `run ${runs}` });
    };

    const app = express();
    app.set("trust proxy", 1);
    app.use(errorEnvelope);
    app.use(requestIdMiddleware);
    app.use("/api/payments/webhooks/stripe", rawBodyParser);
    app.use(express.json({ limit: "20kb" }));
    app.use(sanitizeInput);
    app.get("/ok", (_req, res) => void res.json({ error: "not an error", data: 1 }));
    app.get("/me", authenticate, (req, res) => void res.json({ userUuid: req.user!.userUuid }));
    const inTenant = (req: Request, _res: any, next: any) => { req.tenant = tenant; next(); };
    app.post("/money", inTenant, idempotencyMiddleware, money);
    for (const [path, router] of mounts) app.use(path, router);
    app.use(notFoundHandler);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
        console.log("\nBodies and tokens");
        const success = await call("GET", "/ok");
        check("success body untouched", JSON.stringify(success.body), '{"error":"not an error","data":1}');
        check("malformed JSON", outcome(await call("POST", "/money", {}, '{"card": 4242')), "400 INVALID_JSON");
        const big = await call("POST", "/money", {}, JSON.stringify({ x: "y".repeat(30_000) }));
        check("body too large", `${outcome(big)} ${envelopeProblem(big)}`, "413 PAYLOAD_TOO_LARGE ok");
        check("unknown route", outcome(await call("GET", "/nope")), "404 NOT_FOUND");

        const claims = { userUuid: user.uuid, role: "ADMIN", tokenVersion: user.tokenVersion };
        const token = signAccessToken(claims);
        const me = async (authorization?: string) => outcome(await call("GET", "/me", authorization === undefined ? {} : { authorization }));
        check("valid token", (await call("GET", "/me", { authorization: `Bearer ${token}` })).status, 200);
        check("no token", await me(), "401 AUTH_REQUIRED");
        check("other scheme", await me("Basic abc"), "401 AUTH_REQUIRED");
        check("garbage", await me("Bearer bad"), "401 ACCESS_TOKEN_INVALID");
        check("expired", await me(`Bearer ${jwt.sign(claims, env.ACCESS_TOKEN_SECRET, { expiresIn: -5 })}`), "401 ACCESS_TOKEN_EXPIRED");
        check("expired, wrong signature", await me(`Bearer ${jwt.sign(claims, "other", { expiresIn: -5 })}`), "401 ACCESS_TOKEN_INVALID");
        check("no userUuid in it", await me(`Bearer ${jwt.sign({ role: "ADMIN" }, env.ACCESS_TOKEN_SECRET)}`), "401 ACCESS_TOKEN_INVALID");
        check("old token version", await me(`Bearer ${signAccessToken({ ...claims, tokenVersion: user.tokenVersion + 1 })}`), "401 TOKEN_REVOKED");
        await prisma.user.update({ where: { uuid: user.uuid }, data: { isBanned: true } });
        check("banned", await me(`Bearer ${token}`), "401 ACCOUNT_BLOCKED");
        await prisma.user.update({ where: { uuid: user.uuid }, data: { isBanned: false } });
        databaseDown = true;
        check("database down", await me(`Bearer ${token}`), "500 INTERNAL_ERROR");
        databaseDown = false;

        console.log("\nIdempotency-Key");
        const pay = (key: string, body: object) => call("POST", "/money", { "idempotency-key": key }, JSON.stringify(body));
        const key = () => crypto.randomUUID();
        check("no key", outcome(await call("POST", "/money", {}, "{}")), "400 IDEMPOTENCY_KEY_REQUIRED");

        const k1 = key();
        const first = await pay(k1, { a: 1, b: { c: 2, d: 3 } });
        runs = 0;
        check("replay, keys in another order", (await pay(k1, { b: { d: 3, c: 2 }, a: 1 })).body.run, first.body.run);
        check("other body", outcome(await pay(k1, { a: 2 })), "409 IDEMPOTENCY_KEY_MISMATCH");
        await prisma.idempotencyKey.updateMany({ where: { tenantUuid: tenant.uuid, key: k1 }, data: { requestHash: null } });
        check("row without a hash is replayed", (await pay(k1, { a: 2 })).status, 201);
        check("  ...none of these ran", runs, 0);

        const k2 = key();
        // The one that runs finishes only after the other four were answered
        let answered = 0;
        const parallel = await Promise.all(Array.from({ length: 5 }, async () => {
            const res = await pay(k2, { mode: "slow" });
            if (++answered === 4) finishSlow();
            return res;
        }));
        check("five at once", parallel.map(outcome).sort().join(), "201 undefined,409 IDEMPOTENCY_IN_PROGRESS,409 IDEMPOTENCY_IN_PROGRESS,409 IDEMPOTENCY_IN_PROGRESS,409 IDEMPOTENCY_IN_PROGRESS");
        check("  ...ran once", runs, 1);
        check("  ...replayed afterwards", `${(await pay(k2, { mode: "slow" })).status} ${runs}`, "201 1");

        // [mode, status, runs after two identical calls]
        for (const [mode, status, expectedRuns] of [["fail", 500, 2], ["limited", 429, 2], ["refuse", 400, 1], ["throw", 409, 1], ["text", 200, 2]] as const) {
            runs = 0;
            const k = key();
            const one = await pay(k, { mode });
            // The text answer releases its key just after it is sent
            if (mode === "text") await new Promise((resolve) => setTimeout(resolve, 100));
            const two = await pay(k, { mode });
            check(`${mode}: two calls run it ${expectedRuns}x`, `${one.status} ${two.status} ${runs}`, `${status} ${status} ${expectedRuns}`);
            if (mode === "throw") check("  ...replay is enveloped once", `${outcome(two)} ${envelopeProblem(two)}`, "409 ALREADY_PAID ok");
        }

        const k3 = key();
        const claim = (expiresAt: Date) => prisma.idempotencyKey.create({ data: { tenantUuid: tenant.uuid, key: k3, route: "POST /money", response: {}, statusCode: 0, expiresAt } });
        await claim(new Date(Date.now() - 1000));
        check("a claim left by a dead process expires", (await pay(k3, {})).status, 201);

        console.log("\nReal routes: no token / bad token / malformed JSON / wrong fields");
        const id = crypto.randomUUID();
        const routes: Array<[string, string]> = [
            ["GET", "/api/auth/me"], ["POST", "/api/auth/password/change"],
            ["GET", "/api/store"], ["POST", "/api/store"], ["PATCH", `/api/store/${id}`],
            ["POST", "/api/tenant"], ["GET", "/api/tenant/dashboard"], ["POST", "/api/tenant/staff/invite"],
            ["GET", `/api/admin/menu/categories/${id}`], ["POST", "/api/admin/menu/categories"], ["POST", "/api/admin/menu/categories/reorder"],
            ["POST", "/api/staff"], ["PATCH", `/api/staff/${id}`], ["POST", `/api/staff/${id}/reset-pin`],
            ["GET", "/api/order"], ["POST", "/api/order"], ["GET", `/api/order/${id}`],
            ["POST", "/api/payments/start"], ["POST", `/api/payments/${id}/retry`], ["GET", `/api/payments/${id}/status`],
            ["POST", "/api/cashier/process"], ["POST", `/api/cashier/${id}/void`], ["POST", `/api/cashier/refunds/${id}/pay-cash`],
            ["GET", "/api/financial/reconciliation/overview"], ["POST", `/api/financial/reconciliation/${id}/resolve`],
            ["GET", "/api/dashboards/tenant/overview"], ["GET", "/api/admin/dashboard/overview"], ["GET", "/api/admin/analytics/kpis"],
            ["PUT", "/api/admin/platform/maintenance"], ["GET", "/api/webhooks"], ["POST", "/api/webhooks"], ["GET", "/api/admin/webhooks/dlq"],
            ["GET", "/api/security/devices"], ["POST", "/api/plans"], ["GET", "/api/subscriptions/current"], ["POST", "/api/subscriptions"],
        ];
        const signedIn = { authorization: `Bearer ${token}`, "x-tenant-uuid": tenant.uuid, "idempotency-key": key() };
        const sweep = await Promise.all(routes.map(async ([method, path]) => {
            const problems: string[] = [];
            const statuses: string[] = [];
            const expect = (name: string, res: Reply, code?: string) => {
                statuses.push(outcome(res));
                const problem = envelopeProblem(res);
                if (problem !== "ok") problems.push(`${name}: ${problem}`);
                if (code && outcome(res) !== code) problems.push(`${name}: ${outcome(res)}`);
            };
            const body = method === "GET" ? undefined : "{}";
            expect("no token", await call(method, path, {}, body), "401 AUTH_REQUIRED");
            expect("bad token", await call(method, path, { authorization: "Bearer bad" }, body), "401 ACCESS_TOKEN_INVALID");
            if (body) {
                expect("malformed", await call(method, path, signedIn, '{"a":'), "400 INVALID_JSON");
                // Nothing here is a valid value for any route
                expect("wrong fields", await call(method, path, signedIn, '{"name":7,"email":[],"items":"x","planUuid":{},"enabled":"x","url":1}'));
            }
            return { label: `${method} ${path.replaceAll(id, ":uuid")}`, problems, last: body ? statuses.at(-1) : "" };
        }));
        for (const { label, problems, last } of sweep) check(`${label}${last ? ` [${last}]` : ""}`, problems.join("; ") || "ok", "ok");

        console.log("\nPublic routes with a bad body");
        for (const [path, body] of [
            ["/api/auth/login/password", '{"email":{"contains":""}}'], ["/api/auth/signup/request-otp", "{}"], ["/api/auth/password/forgot", "{}"],
            ["/api/auth/password/reset", "{}"], ["/api/invitations/accept", "{}"], ["/api/payments/webhooks/stripe", "{}"], ["/api/plans/compare", "{}"],
        ]) {
            const res = await call("POST", path, {}, body);
            check(`POST ${path} [${outcome(res)}]`, envelopeProblem(res), "ok");
        }
    } finally {
        server.close();
        await prisma.idempotencyKey.deleteMany({ where: { tenantUuid: tenant.uuid } });
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-contract-errors failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
