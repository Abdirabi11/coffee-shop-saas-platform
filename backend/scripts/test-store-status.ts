// LOCAL STORE STATUS CHECKS
// Deactivates and reactivates a store over HTTP: refused while a drawer, an
// order or a time entry is open; once closed it takes no orders, clock-ins,
// PIN unlocks or drawers, and its live dashboards are cut off; it only opens
// again if the plan has room. Then the tenant header of the public category
// list, and the payment providers /start accepts. Mounts the real routers and
// DashboardSocket on a throwaway port. Every run creates its own users and
// tenants (left behind, tagged with the run id).
//
//   npx tsx scripts/test-store-status.ts
//
// Exits non-zero if any check fails. Local databases only.
import "dotenv/config";
import crypto from "node:crypto";
import http from "node:http";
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
const { default: bcrypt } = await import("bcrypt");
const { WebSocket } = await import("ws");
const { DashboardSocket } = await import("../src/websockets/DashboardSocket.ts");
const { default: storeRoutes } = await import("../src/routes/store/store.routes.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");
const { default: posRoutes } = await import("../src/routes/pos/pos.routes.ts");
const { TerminalService } = await import("../src/services/pos/Terminal.service.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");
const { default: menuRoutes } = await import("../src/routes/menu/menu.routes.ts");
const { default: paymentRoutes } = await import("../src/routes/payment/Payment.routes.ts");
const { default: publicCategoryRoutes } = await import("../src/routes/public/category.routes.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
let seq = 0;
type Session = { token: string; tenantUuid: string };
type Reply = { status: number; body: any };
let base = "";
async function call(method: string, path: string, who?: Session, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`${base}/api${path}`, {
        method,
        headers: {
            ...(who && { authorization: `Bearer ${who.token}`, "x-tenant-uuid": who.tenantUuid }),
            ...(body !== undefined && { "content-type": "application/json" }),
            ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code ?? ""}`.trim();
function must(label: string, res: Reply, status: number) {
    check(label, res.status, status);
    if (res.status !== status) throw new Error(`"${label}" answered ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
}

async function person(name: string, extra: { pinHash?: string } = {}) {
    return prisma.user.create({
        data: { phoneNumber: `+1444${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "status", ...extra },
    });
}
type User = Awaited<ReturnType<typeof person>>;
const session = (user: User, tenantUuid: string): Session => ({
    token: signAccessToken({ userUuid: user.uuid, role: user.globalRole as any, tenantUuid, tokenVersion: user.tokenVersion }),
    tenantUuid,
});

async function business(label: string, maxStores: number) {
    const slug = `status-${label.toLowerCase()}-${runId}`;
    const owner = await person(`Owner${label}`);
    const tenant = await prisma.tenant.create({ data: { name: slug, slug, email: `${slug}@example.test`, ownerUuid: owner.uuid } });
    const plan = await prisma.plan.create({
        data: {
            name: slug, slug,
            versions: { create: { version: 1, priceMonthly: 0, features: {} } },
            prices: { create: { interval: "MONTHLY", amount: 0 } },
            quotas: { create: { quotaKey: "maxStores", quotaName: "maxStores", limit: maxStores } },
        },
    });
    await SubscriptionService.createSubscription({ tenantUuid: tenant.uuid, planUuid: plan.uuid, interval: "MONTHLY" });
    const member = await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, role: "TENANT_ADMIN", slug: `${slug}-owner` } });
    return { tenantUuid: tenant.uuid, owner: session(owner, tenant.uuid), ownerUser: owner, ownerMember: member };
}

async function shop(tenantUuid: string, label: string, timezone = "UTC") {
    const store = await prisma.store.create({
        data: { tenantUuid, name: `status ${label}`, slug: `status-${label.toLowerCase()}-${runId}-${seq++}`, city: "Mogadishu", timezone },
    });
    await prisma.storeOpeningHour.createMany({
        data: (["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"] as const).map((dayOfWeek) => ({
            tenantUuid, storeUuid: store.uuid, dayOfWeek, periods: [], is24Hours: true,
        })),
    });
    return store.uuid;
}

async function staff(tenantUuid: string, storeUuid: string, role: "ADMIN" | "MANAGER" | "SHIFT_SUPERVISOR" | "CASHIER", extra: { pinHash?: string } = {}) {
    const user = await person(role, extra);
    const member = await prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, slug: `status-${runId}-${seq++}` } });
    await prisma.userStore.create({ data: { userUuid: user.uuid, tenantUserUuid: member.uuid, tenantUuid, storeUuid, role, canOpenDrawer: true } });
    return { ...session(user, tenantUuid), user, member };
}

function assertLocal() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
}

async function main() {
    assertLocal();
    const alpha = await business("Alpha", 2);
    const beta = await business("Beta", 2);
    const { tenantUuid, owner } = alpha;
    const one = await shop(tenantUuid, "One");
    const two = await shop(tenantUuid, "Two");
    const admin = await staff(tenantUuid, one, "ADMIN");
    const manager = await staff(tenantUuid, one, "MANAGER");
    const cashier = await staff(tenantUuid, one, "CASHIER", { pinHash: await bcrypt.hash("4821", 4) });
    const category = await prisma.category.create({ data: { tenantUuid, storeUuid: one, name: "Coffee", slug: "coffee" } });
    const product = await prisma.product.create({ data: { tenantUuid, storeUuid: one, categoryUuid: category.uuid, name: "Latte", basePrice: 350 } });

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/store", storeRoutes);
    app.use("/api/staff", staffRoutes);
    app.use("/api/pos", posRoutes);
    app.use("/api/order", orderRoutes);
    app.use("/api/menu", menuRoutes);
    app.use("/api/payments", paymentRoutes);
    app.use("/api/public/categories", publicCategoryRoutes);
    app.use(errorHandler);
    const server = http.createServer(app);
    const io = (new DashboardSocket(server) as any).io;
    server.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    const { port } = server.address() as AddressInfo;
    base = `http://127.0.0.1:${port}`;

    const deactivate = (who: Session | undefined, storeUuid = one, body: unknown = { reason: "Closed for the season" }) =>
        call("POST", `/store/${storeUuid}/deactivate`, who, body);
    const reactivate = (who: Session | undefined, storeUuid = one) => call("POST", `/store/${storeUuid}/reactivate`, who);
    const order = () => call("POST", "/order", cashier, { storeUuid: one, orderType: "TAKEAWAY", items: [{ productUuid: product.uuid, quantity: 1 }] }, { "idempotency-key": crypto.randomUUID() });
    const clockIn = () => call("POST", "/staff/time-entry/clock-in", cashier, { storeUuid: one, deviceId: "till" });
    const till = await TerminalService.register({
        tenantUuid, storeUuid: one, name: "Till", deviceId: "till",
        actor: { userUuid: manager.user.uuid, tenantUserUuid: manager.member.uuid, ipAddress: "127.0.0.1", userAgent: "test" },
    });
    const unlock = () => call("POST", "/pos/unlock", undefined, { pin: "4821", userUuid: cashier.user.uuid }, {
        "x-terminal-uuid": till.terminal.uuid, "x-terminal-secret": till.terminalSecret,
    });
    const openDrawer = () => call("POST", "/staff/cash-drawer/open", cashier, { storeUuid: one, startingCash: 1000, terminalId: `T-${runId}` });
    const isActive = async (storeUuid: string) => (await call("GET", "/store", owner)).body.data.find((s: any) => s.uuid === storeUuid)?.isActive;
    const menuCategories = async () => (await call("GET", `/menu/${one}`, undefined, undefined, { "x-tenant-uuid": tenantUuid })).body.data.categories.length;

    // Raw Socket.IO v4: "0" open, "40{auth}" connect, "42[...]" an event
    const room = `store:${one}`;
    const inRoom = async () => (await io.in(room).fetchSockets()).length;
    const until = async (done: () => Promise<boolean>) => {
        for (let i = 0; i < 100 && !(await done()); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    };
    const ws = new WebSocket(`ws://127.0.0.1:${port}/socket.io/dashboard/?EIO=4&transport=websocket`);
    const received: string[] = [];
    ws.on("message", (data: Buffer) => {
        const message = data.toString();
        received.push(message);
        if (message.startsWith("0")) ws.send(`40${JSON.stringify({ token: manager.token })}`);
        else if (message === "2") ws.send("3");
        else if (message.startsWith("40")) ws.send(`42${JSON.stringify(["subscribe", room])}`);
    });

    try {
        console.log(`Run ${runId}\n\nWhile it's open`);
        await until(async () => (await inRoom()) === 1);
        check("manager's dashboard is in the store's room", await inRoom(), 1);
        check("unlock with a PIN", (await unlock()).status, 200);
        check("the menu has its category", await menuCategories(), 1);

        console.log("\nRefused while there is open work");
        const blocked = async () => {
            const res = await deactivate(owner);
            return `${outcome(res)} ${Object.values(res.body?.error?.details ?? {}).join("/")}`; // drawers/orders/time entries
        };
        const drawerUuid = must("drawer opened", await openDrawer(), 201).drawer.uuid;
        check("  ...open drawer", await blocked(), "409 STORE_HAS_OPEN_WORK 1/0/0");
        await prisma.cashDrawer.update({ where: { uuid: drawerUuid }, data: { status: "CLOSED", closedAt: new Date() } });
        const orderUuid = must("order placed", await order(), 201).order.uuid;
        for (const status of ["PENDING", "PAID", "PREPARING", "READY"] as const) {
            await prisma.order.update({ where: { uuid: orderUuid }, data: { status } });
            check(`  ...${status} order`, await blocked(), "409 STORE_HAS_OPEN_WORK 0/1/0");
        }
        await prisma.order.update({ where: { uuid: orderUuid }, data: { status: "COMPLETED" } });
        const entryUuid = must("clocked in", await clockIn(), 201).timeEntry.uuid;
        check("  ...open time entry", await blocked(), "409 STORE_HAS_OPEN_WORK 0/0/1");
        await prisma.timeEntry.update({ where: { uuid: entryUuid }, data: { clockOutAt: new Date() } });
        check("still active", await isActive(one), true);
        check("  ...and still streaming", await inRoom(), 1);

        console.log("\nWho may not");
        for (const [name, attempt] of [["deactivate", deactivate], ["reactivate", reactivate]] as const) {
            const statuses = [];
            for (const who of [undefined, manager, cashier, beta.owner]) statuses.push((await attempt(who)).status);
            check(`${name}: no token, manager, cashier, another tenant`, statuses.join(), "401,403,403,404");
        }
        check("the store's admin, for another store", (await deactivate(admin, two)).status, 403);
        check("no reason", outcome(await deactivate(owner, one, {})), "400 VALIDATION_ERROR");
        check("force doesn't exist", (await order()).status, 201);
        await prisma.order.updateMany({ where: { storeUuid: one, status: "PENDING" }, data: { status: "PAID" } });
        check("  ...so it changes nothing", outcome(await deactivate(owner, one, { reason: "Closing", force: true })), "409 STORE_HAS_OPEN_WORK");
        await prisma.order.updateMany({ where: { storeUuid: one }, data: { status: "COMPLETED" } });

        console.log("\nDeactivated");
        const twice = await Promise.all([deactivate(admin), deactivate(admin)]);
        check("by the store's admin, twice at once", twice.map(outcome).sort().join(), "200,409 STORE_ALREADY_INACTIVE");
        const row = await prisma.store.findUniqueOrThrow({ where: { uuid: one } });
        check("  ...stored", `${row.active} ${row.status}`, "false INACTIVE");
        const audit = await prisma.auditLog.findMany({ where: { storeUuid: one, action: "STORE_DEACTIVATED" } });
        check("  ...audited once, with who and why", `${audit.length} ${audit[0]?.userUuid === admin.user.uuid} ${(audit[0]?.metadata as any)?.reason}`, "1 true Closed for the season");
        check("  ...listed, flagged", `${await isActive(one)} ${await isActive(two)}`, "false true");
        check("sockets left the room", await inRoom(), 0);
        const denied = received.length;
        ws.send(`42${JSON.stringify(["subscribe", room])}`);
        await until(async () => received.slice(denied).some((m) => m.includes("subscribe:denied")));
        check("  ...and can't rejoin", `${received.slice(denied).some((m) => m.includes("subscribe:denied"))} ${await inRoom()}`, "true 0");
        const orders = await prisma.order.count({ where: { storeUuid: one } });
        const refused = await order();
        check("order", `${refused.status} ${JSON.stringify(refused.body.error).includes("closed")}`, "400 true");
        check("  ...none was made", await prisma.order.count({ where: { storeUuid: one } }), orders);
        check("clock-in", outcome(await clockIn()), "409 STORE_INACTIVE");
        check("unlock", outcome(await unlock()), "409 STORE_INACTIVE");
        check("drawer", outcome(await openDrawer()), "409 STORE_INACTIVE");
        check("the menu is empty at once", await menuCategories(), 0);

        console.log("\nReactivate");
        const three = await shop(tenantUuid, "Three"); // takes the freed place
        check("beyond the plan's 2 stores", outcome(await reactivate(owner)), "409 PLAN_LIMIT_REACHED");
        check("  ...still inactive", await isActive(one), false);
        must("make room", await deactivate(owner, three), 200);
        const again = must("reactivated", await reactivate(owner), 200);
        check("  ...operational", again.data.operational, true);
        check("  ...audited", await prisma.auditLog.count({ where: { storeUuid: one, action: "STORE_REACTIVATED" } }), 1);
        must("  ...takes orders", await order(), 201);
        check("  ...unlocks", (await unlock()).status, 200);
        check("  ...menu is back", await menuCategories(), 1);
        await prisma.store.update({ where: { uuid: three }, data: { status: "SUSPENDED" } });
        await prisma.store.update({ where: { uuid: two }, data: { active: false, status: "INACTIVE" } });
        check("a suspended store", outcome(await reactivate(owner, three)), "409 STORE_NOT_REACTIVATABLE");
        check("a store that's already active", outcome(await reactivate(owner)), "409 STORE_ALREADY_ACTIVE");

        console.log("\nPublic categories");
        const categories = (headers: Record<string, string>, storeUuid = one) => call("GET", `/public/categories/${storeUuid}`, undefined, undefined, headers);
        check("no header", outcome(await categories({})), "400 TENANT_REQUIRED");
        check("x-tenant-uuid", must("  ...", await categories({ "x-tenant-uuid": tenantUuid }), 200).categories.length, 1);
        check("x-tenant-id, for one more release", (await categories({ "x-tenant-id": tenantUuid })).status, 200);
        const bad = await categories({ "x-tenant-uuid": "abc" });
        check("not a uuid", `${outcome(bad)} ${bad.body.error.message}`, "400 INVALID_TENANT_UUID x-tenant-uuid must be a valid UUID");
        check("a store of another tenant", outcome(await categories({ "x-tenant-uuid": beta.tenantUuid })), "404 STORE_NOT_FOUND");
        check("no such store", outcome(await categories({ "x-tenant-uuid": tenantUuid }, crypto.randomUUID())), "404 STORE_NOT_FOUND");

        console.log("\nStarting a payment");
        const start = async (body: unknown) => outcome(await call("POST", "/payments/start", cashier, body));
        for (const provider of ["WALLET", "PAYPAL", undefined]) {
            check(`provider ${provider}`, await start({ orderUuid, provider }), "400 VALIDATION_ERROR");
        }
        check("not an order uuid", await start({ orderUuid: { contains: "" }, provider: "STRIPE" }), "400 VALIDATION_ERROR");
        check("a known provider gets past that", await start({ orderUuid: crypto.randomUUID(), provider: "STRIPE" }), "404 ORDER_NOT_FOUND");
    } finally {
        ws.close();
        io.close();
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-store-status failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
