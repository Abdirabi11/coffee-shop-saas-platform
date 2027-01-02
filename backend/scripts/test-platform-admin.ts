// LOCAL PLATFORM CONSOLE CHECKS
// What a super admin looks up and changes over HTTP: finding tenants and
// users, who is banned or suspended and why, every plan including disabled
// ones, that every dashboard and analytics endpoint answers, a store's
// dashboards for a super admin, offering a plan at sign-up, and changing a
// quota under a subscriber.
// Mounts the real routers in a throwaway Express app. Every run creates its
// own users, tenants and plans (left behind, tagged with the run id; the plan
// is made private again, so that sign-up doesn't offer it).
//
//   pnpm tsx scripts/test-platform-admin.ts
//
// Exits non-zero if any check fails. Local databases only.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { SubscriptionService } = await import("../src/services/billing/Subscription.service.ts");
const { default: platformRoutes } = await import("../src/routes/superAdmin/superAdmin.routes.ts");
const { default: dashboardRoutes } = await import("../src/routes/dashboards/superadmin.routes.ts");
const { default: analyticsRoutes } = await import("../src/routes/superAdmin/superAdminAnalytics.routes.ts");
const { default: webhookAdminRoutes } = await import("../src/routes/webhooks/webhookAdmin.routes.ts");
const { default: storeDashboardRoutes } = await import("../src/routes/dashboards/store.routes.ts");
const { default: staffDashboardRoutes } = await import("../src/routes/dashboards/staff.routes.ts");
const { default: planRoutes } = await import("../src/routes/billing/plan.routes.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
type Reply = { status: number; body: any };
let base = "";
async function call(method: string, path: string, token?: string, body?: unknown, tenantUuid?: string): Promise<Reply> {
    const res = await fetch(`${base}/api${path}`, {
        method,
        headers: { ...(token && { authorization: `Bearer ${token}` }), ...(body !== undefined && { "content-type": "application/json" }), ...(tenantUuid && { "x-tenant-uuid": tenantUuid }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code ?? ""}`.trim();

const person = (firstName: string, lastName: string, globalRole: "SUPER_ADMIN" | "CUSTOMER" = "CUSTOMER") => prisma.user.create({
    data: {
        phoneNumber: `+1777${crypto.randomInt(10_000_000, 99_999_999)}`, email: `${firstName}-${runId}@platform.test`.toLowerCase(),
        firstName, lastName, globalRole, passwordHash: "secret-hash", pinHash: "secret-pin",
    },
});
const tokenOf = (user: { uuid: string; globalRole: string; tokenVersion: number }, tenantUuid?: string) =>
    signAccessToken({ userUuid: user.uuid, role: user.globalRole as any, tenantUuid, tokenVersion: user.tokenVersion });

async function main() {
    const db = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
    if (!["localhost", "127.0.0.1", "::1"].includes(db.hostname.replace(/^\[|\]$/g, ""))) {
        throw new Error(`Refusing to run against non-local database host "${db.hostname}"`);
    }
    console.log(`Database: ${db.hostname}${db.pathname}`);

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/admin/platform", platformRoutes);
    app.use("/api/admin/dashboard", dashboardRoutes);
    app.use("/api/admin/analytics", analyticsRoutes);
    app.use("/api/admin/webhooks", webhookAdminRoutes);
    app.use("/api/dashboards/store", storeDashboardRoutes);
    app.use("/api/dashboards/staff", staffDashboardRoutes);
    app.use("/api/plans", planRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const root = tokenOf(await person("Root", "Platform", "SUPER_ADMIN"));
    const P = "/admin/platform";

    console.log("\n1. A new plan, offered and hidden");
    const plan = (await call("POST", "/plans", root, { name: `Console ${runId}`, tier: "STARTER" })).body.plan;
    const planPath = `${P}/plans/${plan.uuid}`;
    const offered = async () => (await call("GET", "/plans?isPublic=true")).body.plans.some((p: any) => p.uuid === plan.uuid);
    const listed = async () => (await call("GET", `${P}/plans`, root)).body.data.find((p: any) => p.uuid === plan.uuid);
    check("starts private", `${(await listed())?.isPublic} ${await offered()}`, "false false");
    const early = await call("PUT", `${planPath}/visibility`, root, { isPublic: true });
    check("can't be offered without a price and a version", `${outcome(early)} ${early.body.error.details?.missing}`, "409 PLAN_NOT_READY price,version");
    await call("POST", `/plans/${plan.uuid}/prices`, root, { interval: "YEARLY", amount: 10_000 });
    await call("POST", `/plans/${plan.uuid}/versions`, root, { priceMonthly: 1900, features: {} });
    const yearly = await call("PUT", `${planPath}/visibility`, root, { isPublic: true });
    check("  ...nor with only a yearly price", `${outcome(yearly)} ${yearly.body.error.details?.missing}`, "409 PLAN_NOT_READY price");
    await call("POST", `/plans/${plan.uuid}/prices`, root, { interval: "MONTHLY", amount: 1900 });
    check("then it can", outcome(await call("PUT", `${planPath}/visibility`, root, { isPublic: true })), "200");
    check("  ...and sign-up offers it", await offered(), true);
    await call("POST", `/plans/${plan.uuid}/disable`, root);
    const disabled = await listed();
    check("disabled: gone from sign-up, still in the console", `${await offered()} ${disabled?.isActive}`, "false false");
    await call("POST", `/plans/${plan.uuid}/enable`, root);
    check("private again", `${outcome(await call("PUT", `${planPath}/visibility`, root, { isPublic: false }))} ${await offered()}`, "200 false");

    console.log("\n2. Tenants");
    const owner = await person("Amina", `Yusuf${runId}`);
    const tenant = await prisma.tenant.create({
        data: { name: `Console Cafe ${runId}`, slug: `console-${runId}`, email: `cafe-${runId}@platform.test`, ownerUuid: owner.uuid },
    });
    await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, role: "TENANT_ADMIN", slug: `owner-${runId}` } });
    await call("POST", `/plans/${plan.uuid}/quotas`, root, { quotaKey: "maxStores", quotaName: "Stores", limit: 2 });
    await SubscriptionService.createSubscription({ tenantUuid: tenant.uuid, planUuid: plan.uuid, interval: "MONTHLY" });
    const store = (label: string, deletedAt: Date | null = null) => prisma.store.create({
        data: { tenantUuid: tenant.uuid, name: label, slug: `${label.toLowerCase()}-${runId}`, city: "Mogadishu", active: !deletedAt, deletedAt },
    });
    await store("North");
    await store("Gone", new Date());

    const find = async (query: string) => (await call("GET", `${P}/tenants?${query}`, root)).body.data;
    const bySlug = await find(`search=CONSOLE-${runId}`);
    const row = bySlug.tenants[0];
    check("found by slug, whatever the case", `${bySlug.pagination.total} ${row?.slug}`, `1 console-${runId}`);
    check("  ...with its owner, plan and open stores", `${row?.owner.uuid === owner.uuid} ${row?.subscription.plan.uuid === plan.uuid} ${row?.storesCount}`, "true true 1");
    check("every word has to match", `${(await find(`search=cafe+${runId}`)).pagination.total} ${(await find(`search=nonsense+${runId}`)).pagination.total}`, "1 0");
    check("found by the owner's phone", (await find(`search=${encodeURIComponent(owner.phoneNumber)}`)).tenants[0]?.uuid, tenant.uuid);

    const detail = async () => (await call("GET", `${P}/tenants/${tenant.uuid}`, root)).body.data;
    const before = await detail();
    const stores = (d: any) => { const u = d.usage.find((x: any) => x.key === "maxStores"); return `${u.used}/${u.limit}`; };
    check("detail: stores, plan version, usage", `${before.stores.map((s: any) => s.name)} v${before.subscription.planVersion} ${stores(before)}`, "North v1 1/2");
    check("  ...a limit the plan doesn't set is null", before.usage.find((u: any) => u.key === "maxStaff").limit, null);

    await call("POST", `/plans/${plan.uuid}/versions`, root, { priceMonthly: 2900, features: {}, quotas: { maxStores: 9 } });
    check("a new version leaves the subscriber on theirs", `v${(await detail()).subscription.planVersion} ${stores(await detail())}`, "v1 1/2");
    check("a quota change", outcome(await call("PUT", `${planPath}/quotas/maxStores`, root, { limit: 5 })), "200");
    check("  ...reaches the subscriber at once", stores(await detail()), "1/5");
    check("  ...subscribers are counted", (await listed()).subscribers, 1);

    await call("POST", `${P}/tenants/${tenant.uuid}/suspend`, root, { reason: "Unpaid for months" });
    const suspended = await find(`status=SUSPENDED&search=${runId}`);
    check("suspended: listed at once, with the reason", `${suspended.tenants[0]?.status} ${suspended.tenants[0]?.suspendedReason}`, "SUSPENDED Unpaid for months");
    await call("POST", `${P}/tenants/${tenant.uuid}/reactivate`, root);
    check("reactivated", `${(await find(`status=SUSPENDED&search=${runId}`)).pagination.total} ${(await detail()).suspendedReason}`, "0 null");

    console.log("\n3. Users");
    const users = async (query: string) => (await call("GET", `${P}/users?${query}`, root)).body.data;
    const found = (await users(`search=amina+yusuf${runId}`)).users;
    check("found by full name, with the business", `${found.length} ${found[0]?.uuid === owner.uuid} ${found[0]?.memberships[0]?.tenant.uuid === tenant.uuid}`, "1 true true");
    check("no hashes or tokens", /secret|hash|token|otp/i.test(JSON.stringify(found)), false);
    await call("POST", `${P}/users/${owner.uuid}/ban`, root, { reason: "Fraud" });
    const banned = (await users(`banned=true&search=${runId}`)).users;
    check("banned: listed, with the reason", `${banned.length} ${banned[0]?.isBanned} ${banned[0]?.banReason}`, "1 true Fraud");
    check("  ...and not among the others", (await users(`banned=false&search=yusuf${runId}`)).pagination.total, 0);
    await call("POST", `${P}/users/${owner.uuid}/unban`, root);
    await prisma.user.update({ where: { uuid: owner.uuid }, data: { isGloballyBanned: true } });
    check("the other ban flag counts too", (await users(`banned=true&search=yusuf${runId}`)).users[0]?.isBanned, true);
    await call("POST", `${P}/users/${owner.uuid}/unban`, root);
    check("unbanned", (await users(`banned=true&search=yusuf${runId}`)).pagination.total, 0);
    const pages = await Promise.all([0, 1].map((offset) => users(`search=${runId}&limit=1&offset=${offset}`)));
    check("pages don't overlap", `${pages.map((p) => p.pagination.hasMore)} ${pages[0].users[0].uuid !== pages[1].users[0].uuid}`, "true,false true");

    console.log("\n4. Who may, and bad requests");
    // The owner's token from after the bans: it has to be valid to be refused for its role
    const ownerToken = tokenOf(await prisma.user.findUniqueOrThrow({ where: { uuid: owner.uuid } }), tenant.uuid);
    const routes: Array<[string, string, unknown?]> = [
        ["GET", `${P}/tenants`], ["GET", `${P}/tenants/${tenant.uuid}`], ["GET", `${P}/users`], ["GET", `${P}/plans`],
        ["PUT", `${planPath}/visibility`, { isPublic: false }], ["PUT", `${planPath}/quotas/maxStores`, { limit: 1 }],
    ];
    for (const [method, path, body] of routes) {
        const label = `${method} ${path.replace(P, "").replace(/[0-9a-f-]{36}/, ":uuid")}`;
        check(`${label}: no token, tenant owner`, `${(await call(method, path, undefined, body)).status} ${(await call(method, path, ownerToken, body)).status}`, "401 403");
    }
    const none = crypto.randomUUID();
    check("unknown tenant", outcome(await call("GET", `${P}/tenants/${none}`, root)), "404 TENANT_NOT_FOUND");
    check("unknown plan", outcome(await call("PUT", `${P}/plans/${none}/visibility`, root, { isPublic: true })), "404 PLAN_NOT_FOUND");
    check("unknown quota", outcome(await call("PUT", `${planPath}/quotas/maxNothing`, root, { limit: 1 })), "404 PLAN_QUOTA_NOT_FOUND");
    for (const path of ["/tenants?status=NOPE", "/tenants?limit=101", "/users?banned=maybe", "/users?offset=-1", "/users?search=a&search=b"]) {
        check(`GET ${path}`, outcome(await call("GET", `${P}${path}`, root)), "400 VALIDATION_ERROR");
    }
    check("a limit of 0", outcome(await call("PUT", `${planPath}/quotas/maxStores`, root, { limit: 0 })), "400 VALIDATION_ERROR");

    console.log("\n5. Every dashboard answers");
    const period = `dateFrom=${new Date(Date.now() - 86_400_000).toISOString()}&dateTo=${new Date().toISOString()}`;
    for (const path of [
        ...["overview", "health", "risk", "alerts", "tenant-health", "tenant-list", `revenue?${period}`, `tenants?${period}`, `growth?${period}`].map((name) => `/admin/dashboard/${name}`),
        ...["kpis", "revenue", "churn", "arpu-ltv", "cohort-retention", "tenant-growth", "fraud", "snapshots?type=CHURN"].map((name) => `/admin/analytics/${name}`),
        "/admin/webhooks/dlq", "/admin/webhooks/statistics",
    ]) check(path.split("?")[0]!, outcome(await call("GET", path, root)), "200");

    console.log("\n6. A store's dashboards, for a super admin viewing the business");
    const viewed = await prisma.store.findFirstOrThrow({ where: { tenantUuid: tenant.uuid } });
    const other = await prisma.tenant.create({ data: { name: `Other ${runId}`, slug: `other-${runId}`, email: `other-${runId}@platform.test`, ownerUuid: (await person("Nora", "Other")).uuid } });
    const S = `/dashboards/store/${viewed.uuid}`, mine = `/dashboards/staff/stores/${viewed.uuid}/me`;
    for (const name of ["overview", "active-orders", "peak-hours", "staff", "products"]) {
        check(`${name}: their tenant, another, none`, (await Promise.all([tenant.uuid, other.uuid, undefined].map(async (t) => outcome(await call("GET", `${S}/${name}`, root, undefined, t))))).join(", "), "200, 404 STORE_NOT_FOUND, 400 TENANT_CONTEXT_REQUIRED");
    }
    check("a shift of their own there: none", outcome(await call("GET", mine, root, undefined, tenant.uuid)), "404 STAFF_NOT_FOUND");
    check("  ...and another tenant's store", outcome(await call("GET", mine, root, undefined, other.uuid)), "404 STORE_NOT_FOUND");
    check("the owner still can", outcome(await call("GET", `${S}/overview`, ownerToken, undefined, tenant.uuid)), "200");

    server.close();
}

let exitCode = 1;
try {
    await main();
    console.log(failures === 0 ? "\nAll platform checks passed" : `\n${failures} check(s) FAILED`);
    exitCode = failures === 0 ? 0 : 1;
} catch (error) {
    console.error("\nPlatform test crashed:", error);
} finally {
    await prisma.$disconnect();
    fakeUpstash?.close();
}
process.exit(exitCode);
