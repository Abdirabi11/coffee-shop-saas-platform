// LOCAL CHECKS: floor roles, kitchen tickets, socket acknowledgement
// Serves the real order, kitchen and cashier routers plus a real
// DashboardSocket on a throwaway port, and calls them over HTTP and WebSocket
// with signed access tokens.
//
// Covers: who may move and who may cancel an order; a double tap changes
// nothing twice; GET /api/kitchen tickets (roles, tenant and store isolation,
// order, filter, no contact data or prices); full orders
// never carry the customer's PIN, password or OTP, or gateway data of its payment and refunds; the REST ticket equals the
// `order:new` ticket for provider and cashier payments; `subscribe` answers.
//
//   npx tsx scripts/test-kitchen.ts
//
// Each run creates its own tenants. Exits non-zero if any check fails. Local
// databases only.
import "dotenv/config";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { PrismaClient, type StoreRole } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname;
if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
    throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
}

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");
const { default: kitchenRoutes } = await import("../src/routes/kitchen/kitchen.routes.ts");
const { default: cashierRoutes } = await import("../src/routes/payment/CashierPayment.routes.ts");
const { OrderStatusService } = await import("../src/services/order/OrderStatus.service.ts");
const { DashboardSocket } = await import("../src/websockets/DashboardSocket.ts");
const { EventBus } = await import("../src/events/eventBus.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
let seq = 0;

type Actor = { userUuid: string; tenantUserUuid: string; token: string };

async function user(name: string) {
    return prisma.user.create({
        data: { phoneNumber: `+1777${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "Kitchen" },
    });
}

async function tenant(label: string) {
    const owner = await user(`${label}Owner`);
    const created = await prisma.tenant.create({
        data: { name: `Kitchen ${label} ${runId}`, slug: `kitchen-${label}-${runId}`, email: `${label}@kitchen.test`, ownerUuid: owner.uuid },
    });
    const store = async (name: string) => {
        const row = await prisma.store.create({
            data: { tenantUuid: created.uuid, name, slug: `kitchen-${name}-${runId}`, city: "Mogadishu" },
        });
        const category = await prisma.category.create({ data: { tenantUuid: created.uuid, storeUuid: row.uuid, name: "Main", slug: `main-${seq++}` } });
        const product = await prisma.product.create({ data: { tenantUuid: created.uuid, storeUuid: row.uuid, categoryUuid: category.uuid, name: "Latte", basePrice: 350 } });
        return { uuid: row.uuid, tenantUuid: created.uuid, productUuid: product.uuid };
    };
    // Tenant role STAFF, as every customer and invited employee has
    const person = async (name: string, storeUuid?: string, role?: StoreRole): Promise<Actor> => {
        const u = await user(name);
        const tu = await prisma.tenantUser.create({ data: { tenantUuid: created.uuid, userUuid: u.uuid, role: "STAFF", slug: `${name}-${runId}` } });
        if (storeUuid && role) {
            await prisma.userStore.create({ data: { userUuid: u.uuid, tenantUserUuid: tu.uuid, tenantUuid: created.uuid, storeUuid, role } });
        }
        const token = signAccessToken({ userUuid: u.uuid, role: "CUSTOMER", tenantUuid: created.uuid, tokenVersion: u.tokenVersion } as any);
        return { userUuid: u.uuid, tenantUserUuid: tu.uuid, token };
    };
    return { uuid: created.uuid, store, person };
}

type Store = { uuid: string; tenantUuid: string; productUuid: string };

function newOrder(store: Store, customer: Actor, extra: Record<string, unknown> = {}) {
    return prisma.order.create({
        data: {
            tenantUuid: store.tenantUuid, storeUuid: store.uuid, tenantUserUuid: customer.tenantUserUuid,
            orderNumber: `KIT-${runId}-${seq++}`, orderType: "DELIVERY",
            customerName: "Asha", customerPhone: "+15550001111", customerNotes: "extra hot",
            deliveryAddress: { street: "1 Secret Street" },
            subtotal: 425, totalAmount: 425, menuVersion: 1, pricingSnapshot: {},
            items: {
                create: {
                    tenantUuid: store.tenantUuid, productUuid: store.productUuid, productName: "Latte", quantity: 1,
                    basePrice: 350, optionsCost: 75, unitPrice: 425, subtotal: 425, finalPrice: 425, specialInstructions: "no foam",
                    selectedOptions: [{ groupName: "Milk", optionName: "Oat", optionUuid: crypto.randomUUID(), cost: 75 }],
                },
            },
            ...extra,
        },
    });
}

const app = express();
app.use(errorEnvelope);
app.use(express.json());
app.use("/api/order", orderRoutes);
app.use("/api/kitchen", kitchenRoutes);
app.use("/api/cashier", cashierRoutes);
app.use(errorHandler);
const server = http.createServer(app);
new DashboardSocket(server);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}) {
    const res = await fetch(`http://${host}${path}`, {
        method,
        headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, headers: res.headers, body: (await res.json()) as any };
}
const move = (token: string, orderUuid: string, status: string, extra = {}) =>
    call("PATCH", `/api/order/${orderUuid}/status`, token, { status, ...extra });
const answer = (r: { status: number; body: any }) => `${r.status} ${r.body.error?.code ?? "ok"}`;
const tickets = (token: string | undefined, storeUuid: string, query = "") =>
    call("GET", `/api/kitchen/stores/${storeUuid}/tickets${query}`, token);

async function until<T>(read: () => T | undefined, ms = 5000): Promise<T | undefined> {
    for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) {
        const value = read();
        if (value !== undefined) return value;
    }
    return undefined;
}

// Just enough of the Socket.IO protocol (v5 over WebSocket) for the checks
async function connect(token: string) {
    const ws = new WebSocket(`ws://${host}/socket.io/dashboard/?EIO=4&transport=websocket`);
    const events: Array<{ name: string; payload: any }> = [];
    const acks = new Map<number, any>();
    let ready = false;
    let nextId = 0;
    ws.onmessage = ({ data }) => {
        const text = String(data);
        if (text[0] === "0") ws.send(`40${JSON.stringify({ token })}`);
        else if (text === "2") ws.send("3");
        else if (text.startsWith("40")) ready = true;
        else if (text.startsWith("42")) {
            const [name, payload] = JSON.parse(text.slice(2));
            events.push({ name, payload });
        } else if (text.startsWith("43")) {
            const [, id, args] = text.match(/^43(\d+)(.*)$/s)!;
            acks.set(Number(id), JSON.parse(args)[0]);
        }
    };
    if (!(await until(() => ready || undefined))) throw new Error("Socket did not connect");
    return {
        events,
        close: () => ws.close(),
        subscribe: async (room: string) => {
            const id = nextId++;
            ws.send(`42${id}${JSON.stringify(["subscribe", room])}`);
            return JSON.stringify(await until(() => acks.get(id)));
        },
        subscribeWithoutAck: (room: string) => ws.send(`42${JSON.stringify(["subscribe", room])}`),
    };
}

const FORBIDDEN_KEY = /price|amount|phone|address|cost|total|payment/i;
function forbiddenKeys(value: unknown): string[] {
    if (!value || typeof value !== "object") return [];
    return Object.entries(value).flatMap(([key, child]) => [
        ...(!Array.isArray(value) && FORBIDDEN_KEY.test(key) ? [key] : []),
        ...forbiddenKeys(child),
    ]);
}

async function run() {
    const a = await tenant("a");
    const b = await tenant("b");
    const [a1, a2, b1] = [await a.store("a1"), await a.store("a2"), await b.store("b1")];
    const barista = await a.person("barista", a1.uuid, "BARISTA");
    const cook = await a.person("cook", a1.uuid, "KITCHEN_STAFF");
    const cashier = await a.person("cashier", a1.uuid, "CASHIER");
    const supervisor = await a.person("supervisor", a1.uuid, "SHIFT_SUPERVISOR");
    const manager = await a.person("manager", a1.uuid, "MANAGER");
    const barista2 = await a.person("barista2", a2.uuid, "BARISTA");
    const customer = await a.person("customer");
    const outsider = await b.person("outsider", b1.uuid, "BARISTA");

    const paid = async (store: Store = a1, extra = {}) => {
        const order = await newOrder(store, customer, extra);
        await OrderStatusService.transition(order.uuid, "PAID", { changedBy: "test" });
        return order;
    };
    const historyRows = (orderUuid: string, toStatus: any) => prisma.orderStatusHistory.count({ where: { orderUuid, toStatus } });

    console.log("\n1. Moving orders");
    const first = await paid();
    for (const status of ["PREPARING", "READY", "COMPLETED"]) {
        const r = await move(barista.token, first.uuid, status);
        check(`barista → ${status}`, `${r.status} ${r.body.order?.status}`, `200 ${status}`);
        if (status === "PREPARING") check("  response has no contact data or prices", forbiddenKeys(r.body).join(), "");
    }
    const second = await paid();
    check("kitchen staff → PREPARING", (await move(cook.token, second.uuid, "PREPARING")).status, 200);
    check("supervisor → READY", (await move(supervisor.token, second.uuid, "READY")).status, 200);

    console.log("\n2. Refusals");
    const guarded = await paid();
    check("no token", answer(await call("PATCH", `/api/order/${guarded.uuid}/status`, undefined, { status: "PREPARING" })), "401 AUTH_REQUIRED");
    check("customer, own order", (await move(customer.token, guarded.uuid, "PREPARING")).status, 403);
    check("barista at another store", (await move(barista2.token, guarded.uuid, "PREPARING")).status, 403);
    check("barista of another tenant", (await move(outsider.token, guarded.uuid, "PREPARING")).status, 404);
    check("status PAID by hand", answer(await move(manager.token, guarded.uuid, "PAID")), "400 VALIDATION_ERROR");
    check("reason over 500", answer(await move(barista.token, guarded.uuid, "PREPARING", { reason: "x".repeat(501) })), "400 VALIDATION_ERROR");
    check("notes over 1000", answer(await move(barista.token, guarded.uuid, "PREPARING", { notes: "x".repeat(1001) })), "400 VALIDATION_ERROR");
    check("PAID → COMPLETED", answer(await move(barista.token, guarded.uuid, "COMPLETED")), "409 INVALID_STATUS_TRANSITION");
    check("cashier cancels a paid order", answer(await move(cashier.token, guarded.uuid, "CANCELLED")), "409 USE_CANCEL_ENDPOINT");
    check("  order untouched by all of these", (await prisma.order.findUniqueOrThrow({ where: { uuid: guarded.uuid } })).status, "PAID");

    const unpaid = await newOrder(a1, customer);
    check("barista cancel", answer(await move(barista.token, unpaid.uuid, "CANCELLED")), "403 INSUFFICIENT_ROLE");
    check("kitchen staff cancel", answer(await move(cook.token, unpaid.uuid, "CANCELLED")), "403 INSUFFICIENT_ROLE");
    check("cashier cancels an unpaid order", (await move(cashier.token, unpaid.uuid, "CANCELLED")).status, 200);

    console.log("\n3. Double tap");
    let changes = 0;
    EventBus.on("ORDER_STATUS_CHANGED", (e) => { if (e.orderUuid === guarded.uuid) changes++; });
    const taps = await Promise.all([1, 2, 3].map(() => move(barista.token, guarded.uuid, "PREPARING")));
    check("three taps at once", taps.map((r) => r.status).join(), "200,200,200");
    const late = await move(barista.token, guarded.uuid, "PREPARING");
    check("a retry later", `${late.status} ${late.body.order?.status}`, "200 PREPARING");
    check("history rows", await historyRows(guarded.uuid, "PREPARING"), 1);
    check("events", changes, 1);

    console.log("\n4. Full orders stay with the counter");
    for (const [name, who, expected] of [["supervisor", supervisor, 200], ["barista", barista, 403], ["kitchen staff", cook, 403]] as const) {
        const statuses = [];
        for (const path of [`/${guarded.uuid}`, `/${guarded.uuid}/timeline`, `/active?storeUuid=${a1.uuid}`]) {
            statuses.push((await call("GET", `/api/order${path}`, who.token)).status);
        }
        check(`${name}: order, timeline, active`, statuses.join(), [expected, expected, expected].join());
    }

    // The order embeds its customer's user record: identity only, no secrets
    const secrets = { pinHash: "leak-pin", passwordHash: "leak-hash", password: "leak-password", otpCode: "leak-otp", resetToken: `leak-reset-${runId}` };
    await prisma.user.update({ where: { uuid: customer.userUuid }, data: { ...secrets, otpExpiresAt: new Date() } });
    const USER_FIELDS = "email,firstName,lastName,phoneNumber,uuid";
    // ...and its payment and refund: receipt and status fields, nothing from the gateway
    const payment = await prisma.payment.create({
        data: {
            orderUuid: guarded.uuid, storeUuid: a1.uuid, tenantUuid: a.uuid,
            amount: 425, currency: "USD", subtotal: 425, tax: 0, paymentFlow: "PROVIDER", paymentMethod: "CARD", provider: "STRIPE", status: "PAID",
            clientSecret: "leak-client-secret", providerRef: "leak-provider-ref", lastError: "leak-last-error", ipAddress: "leak-ip",
            snapshot: { raw: "leak-snapshot" }, orderSnapshot: { raw: "leak-order-snapshot" }, pricingRules: { raw: "leak-pricing-rules" },
        },
    });
    await prisma.refund.create({
        data: {
            tenantUuid: a.uuid, storeUuid: a1.uuid, orderUuid: guarded.uuid, paymentUuid: payment.uuid,
            amount: 125, currency: "USD", type: "PARTIAL", status: "COMPLETED", provider: "STRIPE", processedAt: new Date(),
            reason: "leak-refund-reason", providerRef: "leak-refund-ref", failureReason: "leak-refund-failure", requestedBy: "leak-refund-requester",
            snapshot: { raw: "leak-refund-snapshot" }, metadata: { raw: "leak-refund-metadata" },
        },
    });
    const REFUND_FIELDS = "amount,approvedAt,currency,failedAt,paymentUuid,processedAt,provider,requestedAt,status,type,uuid";
    const PAYMENT_FIELDS = [
        "amount", "amountTendered", "changeGiven", "createdAt", "currency", "discount", "expiresAt", "failedAt", "failureCode",
        "isPartial", "paidAt", "paymentFlow", "paymentMethod", "processedAt", "processedBy", "provider", "receiptNumber",
        "status", "subtotal", "tax", "uuid", "voidedAt",
    ].join();
    for (const [name, who] of [["supervisor", supervisor], ["cashier", cashier], ["the customer", customer]] as const) {
        const one = await call("GET", `/api/order/${guarded.uuid}`, who.token);
        const many = await call("GET", `/api/order?storeUuid=${a1.uuid}`, who.token);
        const users = [one.body.order?.tenantUser?.user, ...(many.body.orders ?? []).map((o: any) => o.tenantUser?.user)];
        check(`${name}: order and list load`, `${one.status},${many.status},${users.length > 1}`, "200,200,true");
        check("  user fields", [...new Set(users.map((u) => Object.keys(u ?? {}).sort().join()))].join(" | "), USER_FIELDS);
        const listed = (many.body.orders ?? []).find((o: any) => o.uuid === guarded.uuid);
        for (const [where, payment] of [["order", one.body.order?.payments?.[0]], ["list", listed?.payments?.[0]]] as const) {
            check(`  payment fields (${where})`, Object.keys(payment ?? {}).sort().join(), PAYMENT_FIELDS);
            check(`  payment status and amount (${where})`, `${payment?.status} ${payment?.amount}`, "PAID 425");
        }
        const refund = one.body.order?.refunds?.[0];
        check("  refund fields (order)", Object.keys(refund ?? {}).sort().join(), REFUND_FIELDS);
        check("  refund status and amount (order)", `${refund?.status} ${refund?.amount}`, "COMPLETED 125");
        check("  refund has no snapshot, providerRef or metadata", !!refund && !/"(snapshot|providerRef|metadata)"/.test(JSON.stringify(refund)), true);
        check("  refunds (list)", listed?.refunds, undefined);
        const text = JSON.stringify([one.body, many.body]);
        check("  auth or gateway secrets, by key or value", (text.match(/"(clientSecret|snapshot|orderSnapshot|providerRef|pinHash|passwordHash|password|otp\w*|resetToken\w*)"|leak-\w+/g) ?? []).join(), "");
    }

    console.log("\n5. Tickets over REST and socket");
    const socket = await connect(barista.token);
    check("subscribe, own store", await socket.subscribe(`store:${a1.uuid}`), '{"ok":true}');
    check("subscribe, another store", await socket.subscribe(`store:${a2.uuid}`), '{"ok":false,"code":"DENIED"}');
    check("  subscribe:denied still sent", await until(() => socket.events.some((e) => e.name === "subscribe:denied" && e.payload.room === `store:${a2.uuid}`) || undefined), true);
    // Postgres refuses a NUL byte, so the room check throws
    check("subscribe, failing check", await socket.subscribe("store:\u0000"), '{"ok":false,"code":"ERROR"}');
    socket.subscribeWithoutAck(`store:${b1.uuid}`);
    check("subscribe without a callback", await until(() => socket.events.some((e) => e.name === "subscribe:denied" && e.payload.room === `store:${b1.uuid}`) || undefined), true);

    const compare = async (label: string, orderUuid: string, source: string) => {
        const pushed = await until(() => socket.events.find((e) => e.name === "order:new" && e.payload.order.uuid === orderUuid)?.payload.order);
        const listed = (await tickets(barista.token, a1.uuid)).body.data.tickets.find((t: any) => t.uuid === orderUuid);
        check(`${label}: REST ticket equals order:new`, !!pushed && isDeepStrictEqual(listed, pushed), true);
        check("  paidAt and statusChangedAt set, equal while PAID", !!listed?.paidAt && listed.paidAt === listed.statusChangedAt, true);
        check("  source", listed?.source, source);
        check("  no price, amount, phone or address keys", forbiddenKeys(listed).join(), "");
        check("  nor their values", /15550001111|Secret Street|425/.test(JSON.stringify({ ...listed, uuid: "", orderNumber: "", createdAt: "", paidAt: "", statusChangedAt: "", items: listed?.items.map((i: any) => ({ ...i, uuid: "" })) })), false);
        return listed;
    };
    const online = await compare("online payment", (await paid()).uuid, "ONLINE");
    check("  modifiers by name", JSON.stringify(online?.items[0].modifiers), '[{"groupName":"Milk","optionName":"Oat"}]');
    await compare("synced order", (await paid(a1, { syncSource: "CLIENT" })).uuid, "OFFLINE_SYNC");

    const counter = await newOrder(a1, customer);
    const sale = await call("POST", "/api/cashier/process", supervisor.token,
        { orderUuid: counter.uuid, paymentMethod: "CARD_TERMINAL", amount: 425, terminalId: "T1", receiptNumber: `R-${runId}` },
        { "Idempotency-Key": crypto.randomUUID() });
    check("supervisor takes a payment", answer(sale), "201 ok");
    await compare("cashier payment", counter.uuid, "ONLINE");
    socket.close();

    console.log("\n6. Ticket list");
    const all = await tickets(barista.token, a1.uuid);
    const list = all.body.data.tickets as any[];
    check("cache header", all.headers.get("cache-control"), "no-store");
    check("serverTime", Math.abs(Date.now() - Date.parse(all.body.data.serverTime)) < 60_000, true);
    check("only open statuses", list.every((t) => ["PAID", "PREPARING", "READY"].includes(t.status)), true);
    check("oldest first", isDeepStrictEqual(list.map((t) => t.createdAt), list.map((t) => t.createdAt).sort()), true);
    const moved = list.find((t) => t.uuid === guarded.uuid);
    check("PREPARING ticket: statusChangedAt after paidAt", moved?.statusChangedAt > moved?.paidAt, true);
    const ready = (await tickets(barista.token, a1.uuid, "?status=READY")).body.data.tickets as any[];
    check("?status=READY", ready.map((t) => t.uuid).join(), second.uuid);
    check("?status=PENDING", answer(await tickets(barista.token, a1.uuid, "?status=PENDING")), "400 VALIDATION_ERROR");
    for (const [name, who] of [["kitchen staff", cook], ["cashier", cashier], ["supervisor", supervisor], ["manager", manager]] as const) {
        check(name, (await tickets(who.token, a1.uuid)).status, 200);
    }
    check("no token", answer(await tickets(undefined, a1.uuid)), "401 AUTH_REQUIRED");
    check("customer", answer(await tickets(customer.token, a1.uuid)), "403 INSUFFICIENT_ROLE");
    check("barista at another store", (await tickets(barista2.token, a1.uuid)).status, 403);
    check("barista of another tenant", (await tickets(outsider.token, a1.uuid)).status, 404);

    console.log("\n7. Burst limit");
    if (fakeUpstash) {
        console.log("  SKIP  Upstash is unreachable and its stand-in does not count requests");
    } else {
        const reads = await Promise.all(Array.from({ length: 30 }, () => call("GET", `/api/order/${guarded.uuid}`, manager.token)));
        check("30 reads at once: 429s", reads.filter((r) => r.status === 429).length, 0);
        const writes = await Promise.all(Array.from({ length: 25 }, () => move(barista2.token, crypto.randomUUID(), "READY")));
        check("25 writes at once: some 429", writes.some((r) => r.status === 429), true);
        check("  at least 20 got through", writes.filter((r) => r.status === 404).length >= 20, true);
    }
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
