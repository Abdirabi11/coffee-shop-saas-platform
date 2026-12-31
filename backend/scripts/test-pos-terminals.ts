// LOCAL CHECKS: terminals, PIN unlock, POS tokens (P1.5)
// Serves the real routers and a real DashboardSocket on a throwaway port and
// calls them over HTTP and WebSocket.
//
// Covers: registering, listing and revoking a terminal; the roster; unlock,
// lock and take-over; two people with the same PIN; the lockout, also under
// parallel guesses; what a POS token can't reach (tenant routes, menu editing,
// terminals, other stores and tenants, owner and super admin rights); orders,
// drawer and cash at the till; every way a session ends; sockets; 4-6 digit PINs.
//
//   npx tsx scripts/test-pos-terminals.ts
//
// Each run creates its own tenants. Exits non-zero if any check fails. Local
// databases only.
import "dotenv/config";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient, type StoreRole } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
    throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
}

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: bcrypt } = await import("bcrypt");
const { default: jwt } = await import("jsonwebtoken");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken, signPosToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { authenticate } = await import("../src/middlewares/auth.middleware.ts");
const { default: posRoutes } = await import("../src/routes/pos/pos.routes.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");
const { default: cashierRoutes } = await import("../src/routes/payment/CashierPayment.routes.ts");
const { default: kitchenRoutes } = await import("../src/routes/kitchen/kitchen.routes.ts");
const { default: tenantDashboardRoutes } = await import("../src/routes/tenant/tenant.routes.ts");
const { default: menuAdminRoutes } = await import("../src/routes/menu/menuAdmin.routes.ts");
const { OrderStatusService } = await import("../src/services/order/OrderStatus.service.ts");
const { AccessRevocationService } = await import("../src/services/staff/AccessRevocation.service.ts");
const { DashboardSocket } = await import("../src/websockets/DashboardSocket.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
let seq = 0;

type Person = { userUuid: string; tenantUserUuid: string; token: string };
type Till = { uuid: string; secret: string };

const app = express();
app.use(errorEnvelope);
app.use(express.json());
app.use("/api/pos", posRoutes);
app.use("/api/staff", staffRoutes);
app.use("/api/order", orderRoutes);
app.use("/api/cashier", cashierRoutes);
app.use("/api/kitchen", kitchenRoutes);
app.use("/api/tenant", tenantDashboardRoutes);
app.use("/api/admin/menu", menuAdminRoutes);
app.get("/api/orders", authenticate, (_req, res) => void res.json({})); // not on the POS list
app.use(errorHandler);
const server = http.createServer(app);
new DashboardSocket(server);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

type Reply = { status: number; body: any };
async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`http://${host}/api${path}`, {
        method,
        headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const answer = (r: Reply) => `${r.status} ${r.body?.error?.code ?? "ok"}`;
const tillHeaders = (till: Till) => ({ "x-terminal-uuid": till.uuid, "x-terminal-secret": till.secret });
const unlock = (till: Till, userUuid: string, pin: string) => call("POST", "/pos/unlock", undefined, { userUuid, pin }, tillHeaders(till));
async function unlocked(till: Till, who: Person, pin: string): Promise<string> {
    const res = await unlock(till, who.userUuid, pin);
    if (res.status !== 200) throw new Error(`Unlock answered ${answer(res)}`);
    return res.body.data.accessToken;
}
const drawerAt = (token: string) => call("GET", "/pos/drawer", token);

async function until(done: () => boolean, ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end && !done(); ) await new Promise((r) => setTimeout(r, 20));
    return done();
}

// Just enough of the Socket.IO protocol (v5 over WebSocket) for the checks
async function connect(token: string) {
    const ws = new WebSocket(`ws://${host}/socket.io/dashboard/?EIO=4&transport=websocket`);
    const acks = new Map<number, any>();
    let state: "waiting" | "open" | "refused" | "closed" = "waiting";
    let nextId = 0;
    ws.onclose = () => { state = "closed"; };
    ws.onmessage = ({ data }) => {
        const text = String(data);
        if (text[0] === "0") ws.send(`40${JSON.stringify({ token })}`);
        else if (text === "2") ws.send("3");
        else if (text.startsWith("40")) state = "open";
        else if (text.startsWith("41")) state = "closed";
        else if (text.startsWith("44")) state = "refused";
        else if (text.startsWith("43")) {
            const [, id, args] = text.match(/^43(\d+)(.*)$/s)!;
            acks.set(Number(id), JSON.parse(args)[0]);
        }
    };
    await until(() => state !== "waiting");
    return {
        state: () => state,
        closed: () => until(() => state === "closed"),
        close: () => ws.close(),
        subscribe: async (room: string) => {
            const id = nextId++;
            ws.send(`42${id}${JSON.stringify(["subscribe", room])}`);
            await until(() => acks.has(id));
            return acks.get(id)?.ok;
        },
    };
}

async function business(label: string) {
    const newUser = (name: string, pin?: string, extra = {}) => prisma.user.create({
        data: {
            phoneNumber: `+1888${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "Till",
            ...(pin && { pinHash: bcrypt.hashSync(pin, 4) }), ...extra,
        },
    });
    const ownerUser = await newUser("Owner", "9999");
    const slug = `pos-${label}-${runId}`;
    const tenant = await prisma.tenant.create({ data: { name: slug, slug, email: `${slug}@example.test`, ownerUuid: ownerUser.uuid } });

    const store = async (name: string) => {
        const { uuid } = await prisma.store.create({ data: { tenantUuid: tenant.uuid, name, slug: `${slug}-${name}`, city: "Mogadishu" } });
        const category = await prisma.category.create({ data: { tenantUuid: tenant.uuid, storeUuid: uuid, name: "Main", slug: `main-${seq++}` } });
        const product = await prisma.product.create({ data: { tenantUuid: tenant.uuid, storeUuid: uuid, categoryUuid: category.uuid, name: "Latte", basePrice: 350 } });
        return { uuid, productUuid: product.uuid };
    };
    const join = async (user: { uuid: string; tokenVersion: number }, storeUuids: string[], role: StoreRole, tenantRole: "STAFF" | "TENANT_ADMIN" = "STAFF", access = {}): Promise<Person> => {
        const member = await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: user.uuid, role: tenantRole, slug: `${slug}-${seq++}` } });
        for (const storeUuid of storeUuids) {
            await prisma.userStore.create({
                data: { userUuid: user.uuid, tenantUserUuid: member.uuid, tenantUuid: tenant.uuid, storeUuid, role, canOpenDrawer: true, canCloseDrawer: true, ...access },
            });
        }
        const token = signAccessToken({ userUuid: user.uuid, role: "CUSTOMER", tenantUuid: tenant.uuid, tokenVersion: user.tokenVersion });
        return { userUuid: user.uuid, tenantUserUuid: member.uuid, token };
    };
    const person = async (name: string, storeUuids: string[], role: StoreRole, pin?: string, access = {}, user = {}) =>
        join(await newUser(name, pin, user), storeUuids, role, "STAFF", access);
    return { uuid: tenant.uuid, store, person, owner: (storeUuids: string[]) => join(ownerUser, storeUuids, "ADMIN", "TENANT_ADMIN") };
}

async function run() {
    const a = await business("a");
    const b = await business("b");
    const [s1, s2, other] = [await a.store("one"), await a.store("two"), await b.store("one")];
    const owner = await a.owner([s1.uuid, s2.uuid]);
    const manager = await a.person("Mona", [s1.uuid, s2.uuid], "MANAGER", "7777");
    const supervisor = await a.person("Said", [s1.uuid], "SHIFT_SUPERVISOR", "5555");
    const cashier = await a.person("Amina", [s1.uuid], "CASHIER", "1234");
    const twin = await a.person("Bilan", [s1.uuid], "CASHIER", "1234"); // the same PIN
    const barista = await a.person("Cali", [s1.uuid], "BARISTA", "2468");
    const target = await a.person("Dahir", [s1.uuid], "CASHIER", "4321"); // gets locked out
    const leaver = await a.person("Ebla", [s1.uuid], "CASHIER", "8642");
    const root = await a.person("Root", [s1.uuid], "CASHIER", "3579", {}, { globalRole: "SUPER_ADMIN" });
    const noPin = await a.person("Nopin", [s1.uuid], "CASHIER");
    const noPos = await a.person("Nopos", [s1.uuid], "CASHIER", "1234", { canAccessPOS: false });
    const elsewhere = await a.person("Faraway", [s2.uuid], "CASHIER", "1234");
    const strangerManager = await b.person("Stranger", [other.uuid], "MANAGER", "1234");
    const expelled = await a.person("Gone", [s1.uuid], "CASHIER", "1234");
    await prisma.tenantUser.update({ where: { uuid: expelled.tenantUserUuid }, data: { isActive: false } });

    console.log("\n1. Registering a terminal");
    const register = (token: string | undefined, storeUuid: string, headers: Record<string, string> = { "x-device-id": `tab-${runId}` }) =>
        call("POST", "/pos/terminals", token, { storeUuid, name: "Front till" }, headers);
    check("no token", answer(await register(undefined, s1.uuid)), "401 AUTH_REQUIRED");
    check("cashier", answer(await register(cashier.token, s1.uuid)), "403 INSUFFICIENT_ROLE");
    check("manager of another tenant", answer(await register(strangerManager.token, s1.uuid)), "404 STORE_NOT_FOUND");
    check("no x-device-id", answer(await register(manager.token, s1.uuid, {})), "400 DEVICE_ID_REQUIRED");
    const registered = await register(manager.token, s1.uuid);
    check("manager", registered.status, 201);
    const till: Till = { uuid: registered.body.data.terminal.uuid, secret: registered.body.data.terminalSecret };
    check("  secret is 32 bytes of hex", /^[0-9a-f]{64}$/.test(till.secret), true);
    const row = await prisma.terminal.findUniqueOrThrow({ where: { uuid: till.uuid } });
    check("  stored as its sha256", row.secretHash, crypto.createHash("sha256").update(till.secret).digest("hex"));
    const listed = await call("GET", `/pos/terminals?storeUuid=${s1.uuid}`, manager.token);
    check("listed", listed.body.data.terminals.map((t: any) => t.uuid).join(), till.uuid);
    check("  without the hash", JSON.stringify([listed.body, registered.body.data.terminal]).includes(row.secretHash), false);
    const second = (await register(owner.token, s1.uuid)).body.data;
    const till2: Till = { uuid: second.terminal.uuid, secret: second.terminalSecret };

    console.log("\n2. Terminal credentials and roster");
    const roster = (headers?: Record<string, string>) => call("GET", "/pos/roster", undefined, undefined, headers);
    check("none", answer(await roster()), "401 TERMINAL_UNAUTHORIZED");
    check("wrong secret", answer(await roster(tillHeaders({ ...till, secret: "0".repeat(64) }))), "401 TERMINAL_UNAUTHORIZED");
    check("unknown terminal", answer(await roster(tillHeaders({ ...till, uuid: crypto.randomUUID() }))), "401 TERMINAL_UNAUTHORIZED");
    const staff = (await roster(tillHeaders(till))).body.data.staff;
    check("roster names", staff.map((s: any) => s.displayName).join(), "Amina T.,Bilan T.,Cali T.,Dahir T.,Ebla T.,Mona T.,Owner T.,Root T.,Said T.");
    check("  only these fields", [...new Set(staff.flatMap(Object.keys))].sort().join(), "displayName,role,userUuid");
    const seen = (await prisma.terminal.findUniqueOrThrow({ where: { uuid: till.uuid } })).lastSeenAt?.getTime();
    await roster(tillHeaders(till));
    check("last seen is set, once a minute", !!seen && (await prisma.terminal.findUniqueOrThrow({ where: { uuid: till.uuid } })).lastSeenAt?.getTime() === seen, true);
    await prisma.store.update({ where: { uuid: s1.uuid }, data: { active: false } });
    check("store closed for business", answer(await roster(tillHeaders(till))), "409 STORE_INACTIVE");
    await prisma.store.update({ where: { uuid: s1.uuid }, data: { active: true } });

    console.log("\n3. Unlock");
    const first = await unlock(till, cashier.userUuid, "1234");
    check("right PIN", answer(first), "200 ok");
    const cashierPos: string = first.body.data.accessToken;
    check("  who and role", `${first.body.data.user.displayName} ${first.body.data.role}`, "Amina T. CASHIER");
    const claims = jwt.decode(cashierPos) as any;
    check("  claims", Object.keys(claims).sort().join(), "exp,iat,posSessionUuid,scope,storeUuid,tenantUuid,terminalUuid,tokenVersion,userUuid");
    check("  for 12 hours", Math.round((claims.exp - claims.iat) / 60), 720);
    check("  token works", answer(await drawerAt(cashierPos)), "200 ok");
    const twinPos = await unlocked(till2, twin, "1234");
    check("same PIN, other person: is themselves", (jwt.decode(twinPos) as any).userUuid, twin.userUuid);
    check("  first one keeps their own till", answer(await drawerAt(cashierPos)), "200 ok");
    for (const [label, who] of [["no PIN set", noPin], ["no POS access", noPos], ["another store", elsewhere], ["no longer a member", expelled]] as const) {
        check(label, answer(await unlock(till, who.userUuid, "1234")), "401 INVALID_PIN");
    }
    check("nobody", answer(await unlock(till, "x", "1234")), "401 INVALID_PIN");
    check("operator object as the user", answer(await call("POST", "/pos/unlock", undefined, { userUuid: { contains: "" }, pin: "1234" }, tillHeaders(till))), "400 VALIDATION_ERROR");
    const takeover = await unlocked(till, manager, "7777");
    check("next person unlocks: the last session ends", answer(await drawerAt(cashierPos)), "401 POS_SESSION_ENDED");
    check("  one open session on the till", await prisma.posSession.count({ where: { terminalUuid: till.uuid, endedAt: null } }), 1);

    console.log("\n4. Lockout");
    const wrong: string[] = [];
    for (let i = 0; i < 5; i++) wrong.push(answer(await unlock(till, target.userUuid, "0000")));
    check("five wrong PINs", wrong.join(), "401 INVALID_PIN,401 INVALID_PIN,401 INVALID_PIN,401 INVALID_PIN,423 PIN_LOCKED");
    const locked = await unlock(till2, target.userUuid, "4321");
    check("right PIN while locked, any till", answer(locked), "423 PIN_LOCKED");
    const retryAfter = locked.body.error.details?.retryAfter;
    check("  says when", retryAfter > 800 && retryAfter <= 900, true);
    const targetRow = { userUuid_storeUuid: { userUuid: target.userUuid, storeUuid: s1.uuid } };
    await prisma.userStore.update({ where: targetRow, data: { pinLockedUntil: new Date(Date.now() - 1000) } });
    check("after it runs out, one wrong PIN doesn't lock again", answer(await unlock(till, target.userUuid, "0000")), "401 INVALID_PIN");
    check("  and the right one works", (await unlock(till, target.userUuid, "4321")).status, 200);
    check("  and resets the count", (await prisma.userStore.findUniqueOrThrow({ where: targetRow })).pinFailedAttempts, 0);
    const burst = await Promise.all(Array.from({ length: 8 }, () => unlock(till2, target.userUuid, "0000")));
    check("eight at once: four counted wrong, then locked", burst.map((r) => r.status).sort().join(), "401,401,401,401,423,423,423,423");
    await prisma.userStore.update({ where: targetRow, data: { pinFailedAttempts: 0, pinLockedUntil: null } });

    console.log("\n5. What a POS token can't do");
    const ownerPos = await unlocked(till, owner, "9999");
    check("owner → tenant dashboard", answer(await call("GET", "/tenant/dashboard", ownerPos)), "403 POS_SCOPE_FORBIDDEN");
    check("owner → edit the menu", answer(await call("POST", "/admin/menu/categories", ownerPos, { storeUuid: s1.uuid, name: "X" })), "403 POS_SCOPE_FORBIDDEN");
    check("owner → register a terminal", answer(await register(ownerPos, s1.uuid)), "403 POS_SCOPE_FORBIDDEN");
    check("path that only starts like an allowed one", answer(await call("GET", "/orders", ownerPos)), "403 POS_SCOPE_FORBIDDEN");
    check("owner → kitchen of their other store", answer(await call("GET", `/kitchen/stores/${s2.uuid}/tickets`, ownerPos)), "404 STORE_NOT_FOUND");
    check("  ...of this store", answer(await call("GET", `/kitchen/stores/${s1.uuid}/tickets`, ownerPos)), "200 ok");
    check("  ...with a normal sign-in, the other store", answer(await call("GET", `/kitchen/stores/${s2.uuid}/tickets`, owner.token)), "200 ok");
    check("another tenant's header", answer(await call("GET", `/kitchen/stores/${s1.uuid}/tickets`, ownerPos, undefined, { "x-tenant-uuid": b.uuid })), "404 TENANT_NOT_FOUND");
    check("staff list of their other store", answer(await call("GET", `/staff/store/${s2.uuid}`, ownerPos)), "404 STORE_NOT_FOUND");
    const hire = (token: string, role: string, storeUuid = s1.uuid, storeRole = "CASHIER") => call("POST", "/staff", token, {
        storeUuid: s1.uuid, storeUuids: [storeUuid], role, storeRoles: { [storeUuid]: storeRole }, pin: "1234", password: "Chosen-by-them-1",
        firstName: "New", lastName: "Hire", phoneNumber: `+1888${crypto.randomInt(10_000_000, 99_999_999)}`,
    });
    check("owner → make a tenant admin", answer(await hire(ownerPos, "TENANT_ADMIN")), "403 ROLE_NOT_ASSIGNABLE");
    check("owner → make a store ADMIN", answer(await hire(ownerPos, "STAFF", s1.uuid, "ADMIN")), "403 ROLE_NOT_ASSIGNABLE");
    check("owner → staff at their other store", answer(await hire(ownerPos, "STAFF", s2.uuid)), "403 ROLE_NOT_ASSIGNABLE");
    check("  none of them exist", await prisma.user.count({ where: { firstName: "New", lastName: "Hire", tenantUsers: { some: { tenantUuid: a.uuid } } } }), 0);
    check("own shifts, naming the other store", answer(await call("GET", `/staff/shifts/user/${owner.userUuid}?storeUuid=${s2.uuid}`, ownerPos)), "404 STORE_NOT_FOUND");
    check("normal token → POS routes", answer(await drawerAt(cashier.token)), "403 POS_SCOPE_REQUIRED");

    const newOrder = (store: { uuid: string; productUuid: string }) => prisma.order.create({
        data: {
            tenantUuid: a.uuid, storeUuid: store.uuid, tenantUserUuid: owner.tenantUserUuid, orderNumber: `POS-${runId}-${seq++}`,
            orderType: "TAKEAWAY", subtotal: 350, totalAmount: 350, menuVersion: 1, pricingSnapshot: {},
            items: { create: { tenantUuid: a.uuid, productUuid: store.productUuid, productName: "Latte", quantity: 1, basePrice: 350, optionsCost: 0, unitPrice: 350, subtotal: 350, finalPrice: 350, selectedOptions: [] } },
        },
    });
    const orderElsewhere = await newOrder(s2);
    check("order of their other store", answer(await call("GET", `/order/${orderElsewhere.uuid}`, ownerPos)), "404 ORDER_NOT_FOUND");
    check("orders without a store", (await call("GET", "/order", ownerPos)).status, 403);
    const rootPos = await unlocked(till, root, "3579");
    check("super admin who is a cashier here: another store", answer(await call("GET", `/kitchen/stores/${s2.uuid}/tickets`, rootPos)), "404 STORE_NOT_FOUND");
    check("  another tenant", answer(await call("GET", `/kitchen/stores/${other.uuid}/tickets`, rootPos, undefined, { "x-tenant-uuid": b.uuid })), "404 TENANT_NOT_FOUND");
    check("  a supervisor's route", (await call("GET", `/staff/approvals/pending/${s1.uuid}`, rootPos)).status, 403);

    console.log("\n6. Working at the till");
    const order = await newOrder(s1);
    const cashierNow = await unlocked(till, cashier, "1234");
    check("no drawer yet", JSON.stringify((await drawerAt(cashierNow)).body.data), '{"drawer":null}');
    const opened = await call("POST", "/staff/cash-drawer/open", cashierNow, { storeUuid: s1.uuid, startingCash: 1000, terminalId: till.uuid });
    check("cashier opens a drawer", `${opened.status} ${opened.body.drawer?.terminalId === till.uuid}`, "201 true");
    const paid = await call("POST", "/cashier/process", cashierNow, {
        orderUuid: order.uuid, paymentMethod: "CASH", amount: 350, amountTendered: 500, changeGiven: 150, terminalId: till.uuid,
    }, { "idempotency-key": crypto.randomUUID() });
    check("  and takes cash", answer(paid), "201 ok");
    const twinNow = await unlocked(till, twin, "1234");
    const shared = (await drawerAt(twinNow)).body.data.drawer;
    check("second cashier sees that drawer", shared?.uuid, opened.body.drawer?.uuid);
    check("  not what it should hold", "expectedCash" in shared, false);
    const supervisorPos = await unlocked(till, supervisor, "5555");
    check("a supervisor does", (await drawerAt(supervisorPos)).body.data.drawer.expectedCash, 1350);
    const ordered = await call("POST", "/order", supervisorPos, { storeUuid: s1.uuid, orderType: "TAKEAWAY", items: [{ productUuid: s1.productUuid, quantity: 1 }] }, { "idempotency-key": crypto.randomUUID() });
    check("supervisor may place an order", ordered.status !== 403, true);
    const baristaPos = await unlocked(till2, barista, "2468");
    for (const status of ["PREPARING", "READY", "COMPLETED"]) {
        check(`barista → ${status}`, (await call("PATCH", `/order/${order.uuid}/status`, baristaPos, { status })).status, 200);
    }
    await OrderStatusService.transition(orderElsewhere.uuid, "PAID", { changedBy: "test" });
    check("barista, another store's order", (await call("PATCH", `/order/${orderElsewhere.uuid}/status`, baristaPos, { status: "PREPARING" })).status, 404);

    console.log("\n7. Sockets");
    const ownerTill2 = await unlocked(till2, owner, "9999");
    const socket = await connect(ownerTill2);
    check("connects", socket.state(), "open");
    check("own room, this store", `${await socket.subscribe(`user:${owner.userUuid}`)} ${await socket.subscribe(`store:${s1.uuid}`)}`, "true true");
    check("other store, tenant, superadmin", `${await socket.subscribe(`store:${s2.uuid}`)} ${await socket.subscribe(`tenant:${a.uuid}`)} ${await socket.subscribe("superadmin")}`, "false false false");

    console.log("\n8. Ending a session");
    const revoke = (token: string) => call("POST", `/pos/terminals/${till2.uuid}/revoke`, token);
    check("cashier revokes a terminal", (await revoke(cashier.token)).status, 403);
    check("another tenant's manager", (await revoke(strangerManager.token)).status, 404);
    check("manager", answer(await revoke(manager.token)), "200 ok");
    check("  its next request", answer(await drawerAt(ownerTill2)), "401 POS_SESSION_ENDED");
    check("  its socket is dropped", await socket.closed(), true);
    check("  can't reconnect", (await connect(ownerTill2)).state() === "open", false);
    check("  can't unlock", answer(await unlock(till2, cashier.userUuid, "1234")), "401 TERMINAL_UNAUTHORIZED");
    await revoke(manager.token);
    const audit = await prisma.auditLog.findMany({ where: { entityUuid: till2.uuid }, orderBy: { createdAt: "asc" } });
    check("  audited once each", audit.map((l) => l.action).join(), "TERMINAL_REGISTERED,TERMINAL_REVOKED");
    check("  without secrets", /secret|pin/i.test(JSON.stringify(audit)) || JSON.stringify(audit).includes(till2.secret), false);

    const toLock = await unlocked(till, cashier, "1234");
    const lockSocket = await connect(toLock);
    check("lock", (await call("POST", "/pos/lock", toLock)).status, 200);
    check("  reuse", answer(await drawerAt(toLock)), "401 POS_SESSION_ENDED");
    check("  its socket is dropped", await lockSocket.closed(), true);

    const leaving = await unlocked(till, leaver, "8642");
    await AccessRevocationService.revokeTenantAccess({ tenantUuid: a.uuid, userUuid: leaver.userUuid, revokedBy: manager.userUuid, reason: "Terminated" });
    check("terminated", answer(await drawerAt(leaving)), "401 POS_SESSION_ENDED");
    check("  session ended too", await prisma.posSession.count({ where: { userUuid: leaver.userUuid, endedAt: null } }), 0);
    check("  can't unlock", answer(await unlock(till, leaver.userUuid, "8642")), "401 INVALID_PIN");

    const aging = await unlocked(till, cashier, "1234");
    const { iat: _iat, exp: _exp, ...body } = jwt.decode(aging) as any;
    check("expired token", answer(await drawerAt(signPosToken(body, new Date(Date.now() - 60_000)))), "401 POS_SESSION_ENDED");
    await prisma.posSession.update({ where: { uuid: body.posSessionUuid }, data: { expiresAt: new Date(Date.now() - 1000) } });
    check("expired session", answer(await drawerAt(aging)), "401 POS_SESSION_ENDED");

    console.log("\n9. PINs");
    const reset = (newPin: unknown) => call("POST", `/staff/${cashier.userUuid}/reset-pin`, supervisor.token, { storeUuid: s1.uuid, newPin });
    const before = await unlocked(till, cashier, "1234");
    for (const pin of ["123", "1234567", "12a4", ""]) check(`reset to "${pin}"`, answer(await reset(pin)), "400 VALIDATION_ERROR");
    check("  session untouched by those", (await drawerAt(before)).status, 200);
    check("reset to six digits", (await reset("135790")).status, 200);
    check("  ends their session", answer(await drawerAt(before)), "401 POS_SESSION_ENDED");
    check("  old PIN", answer(await unlock(till, cashier.userUuid, "1234")), "401 INVALID_PIN");
    check("  new PIN", (await unlock(till, cashier.userUuid, "135790")).status, 200);
    check("the old PIN login is gone", (await call("POST", "/staff/auth/pin", manager.token, { pin: "1234", storeUuid: s1.uuid, deviceId: "t" })).status, 404);
    check("taking over ended the manager's session long ago", answer(await drawerAt(takeover)), "401 POS_SESSION_ENDED");
}

let exitCode = 1;
try {
    console.log(`Run ${runId}`);
    await run();
    console.log(failures === 0 ? "\nAll checks passed" : `\n${failures} check(s) FAILED`);
    exitCode = failures === 0 ? 0 : 1;
} catch (error) {
    console.error("\nTest crashed:", error);
} finally {
    await prisma.$disconnect();
    fakeUpstash?.close();
}
process.exit(exitCode);
