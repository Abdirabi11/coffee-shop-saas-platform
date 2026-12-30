// LOCAL REFUND API CHECKS
// Requests, approves, rejects, lists and pays out refunds over HTTP: partial
// amounts, limits under concurrency, the drawer's cash, idempotent replays,
// and who may do what. Mounts the real routers in a throwaway Express app.
// Every run creates its own users and tenants (left behind, tagged with the
// run id).
//
//   npx tsx scripts/test-refund-api.ts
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
const { PaymentRestrictionService } = await import("../src/services/payment/PaymentRestriction.service.ts");
const { CashierPaymentService } = await import("../src/services/payment/cashier/payment.cashier.service.ts");
const { CashDrawerService } = await import("../src/services/staff/CashDrawer.service.ts");
const { default: financialRoutes } = await import("../src/routes/payment/Financial.routes.ts");
const { default: cashierRoutes } = await import("../src/routes/payment/CashierPayment.routes.ts");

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
        data: { phoneNumber: `+1444${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "refund", ...extra },
    });
}
type User = Awaited<ReturnType<typeof person>>;
const session = (user: User, tenantUuid: string): Session => ({
    token: signAccessToken({ userUuid: user.uuid, role: user.globalRole as any, tenantUuid, tokenVersion: user.tokenVersion }),
    tenantUuid,
});

async function business(label: string, maxStores: number) {
    const slug = `refund-${label.toLowerCase()}-${runId}`;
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
        data: { tenantUuid, name: `refund ${label}`, slug: `refund-${label.toLowerCase()}-${runId}-${seq++}`, city: "Mogadishu", timezone },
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
    const member = await prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, slug: `refund-${runId}-${seq++}` } });
    await prisma.userStore.create({ data: { userUuid: user.uuid, tenantUserUuid: member.uuid, tenantUuid, storeUuid, role, canOpenDrawer: true } });
    return { ...session(user, tenantUuid), user, member };
}

function assertLocal() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
}

async function main() {
    assertLocal();
    const alpha = await business("Alpha", 5);
    const beta = await business("Beta", 5);
    const { tenantUuid } = alpha;
    const one = await shop(tenantUuid, "One");
    const two = await shop(tenantUuid, "Two", "Asia/Tokyo"); // UTC+9, no DST
    const manager = await staff(tenantUuid, one, "MANAGER");
    const manager2 = await staff(tenantUuid, one, "MANAGER");
    const supervisor = await staff(tenantUuid, one, "SHIFT_SUPERVISOR");
    const cashier = await staff(tenantUuid, one, "CASHIER");
    const elsewhere = await staff(tenantUuid, two, "MANAGER");
    const customer = async () => {
        const user = await person("Customer");
        return prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, slug: `refund-customer-${runId}-${seq++}` } });
    };
    const regular = await customer();

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/financial", financialRoutes);
    app.use("/api/cashier", cashierRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const terminalId = `T-${runId}`;
    const drawer = await CashDrawerService.openDrawer({
        tenantUuid, storeUuid: one, userUuid: cashier.user.uuid, startingCash: 5000, terminalId, openedBy: cashier.user.uuid,
    });
    const expectedCash = async () => (await CashDrawerService.expectedTotals(prisma as any,
        await prisma.cashDrawer.findUniqueOrThrow({ where: { uuid: drawer.uuid }, include: { cashDrops: true } }))).expectedCash;
    const newOrder = (amount: number, member = regular.uuid, storeUuid = one) => prisma.order.create({
        data: {
            tenantUuid, storeUuid, tenantUserUuid: member, orderNumber: `RA-${runId}-${seq++}`,
            subtotal: amount, totalAmount: amount, menuVersion: 1, pricingSnapshot: {},
        },
    });
    async function sale(amount: number, method: "CASH" | "CARD_TERMINAL" = "CASH", member = regular.uuid) {
        const order = await newOrder(amount, member);
        await CashierPaymentService.processPayment({
            orderUuid: order.uuid, tenantUuid, paymentMethod: method, amount,
            ...(method === "CASH" && { amountTendered: amount, changeGiven: 0 }),
            processedBy: cashier.user.uuid, deviceId: "refund-api", terminalId, idempotencyKey: crypto.randomUUID(),
        });
        return order.uuid;
    }
    async function stripeSale(amount: number, storeUuid = one) {
        const order = await newOrder(amount, regular.uuid, storeUuid);
        await prisma.payment.create({
            data: {
                orderUuid: order.uuid, tenantUuid, storeUuid, amount, currency: "USD", subtotal: amount, tax: 0, discount: 0,
                paymentFlow: "PROVIDER", paymentMethod: "STRIPE", provider: "STRIPE", providerRef: `pi_${crypto.randomUUID()}`,
                status: "PAID", paidAt: new Date(), snapshot: {}, orderSnapshot: {}, pricingRules: {},
            },
        });
        return order.uuid;
    }
    const request = (who: Session | undefined, orderUuid: string, amount?: number, key: string | null = crypto.randomUUID(), reason = "Wrong drink") =>
        call("POST", "/financial/refunds", who, { orderUuid, amount, reason }, key ? { "idempotency-key": key } : {});
    const payOut = (refundUuid: string) => call("POST", `/cashier/refunds/${refundUuid}/pay-cash`, cashier, { drawerUuid: drawer.uuid });
    const paymentStatus = async (orderUuid: string) => (await prisma.payment.findUniqueOrThrow({ where: { orderUuid } })).status;

    try {
        console.log(`Run ${runId}\n\nPartial + partial = full, in cash`);
        const cashOrder = await sale(1000);
        const orderStatus = (await prisma.order.findUniqueOrThrow({ where: { uuid: cashOrder } })).status;
        check("drawer: 5000 + 1000 sale", await expectedCash(), 6000);
        const first = must("400 of 1000", await request(manager, cashOrder, 400), 201).data;
        check("  ...the money is handed over next", `${first.type} ${first.status} ${first.nextAction}`, "PARTIAL REQUESTED PAY_CASH");
        check("  ...no provider snapshot in the answer", "snapshot" in first || "metadata" in first, false);
        check("  ...drawer untouched until then", await expectedCash(), 6000);
        must("  ...paid out", await payOut(first.uuid), 200);
        check("  ...drawer expects 400 less", await expectedCash(), 5600);
        check("  ...payment", await paymentStatus(cashOrder), "PARTIALLY_REFUNDED");
        const second = must("the rest, no amount given", await request(supervisor, cashOrder), 201).data;
        check("  ...is 600", second.amount, 600);
        check("a third while that waits", outcome(await request(manager, cashOrder, 1)), "409 NOTHING_TO_REFUND");
        must("  ...paid out", await payOut(second.uuid), 200);
        check("  ...drawer", await expectedCash(), 5000);
        check("  ...payment", await paymentStatus(cashOrder), "REFUNDED");
        check("a third after", outcome(await request(manager, cashOrder, 1)), "409 PAYMENT_NOT_REFUNDABLE");
        check("the order's status is untouched", (await prisma.order.findUniqueOrThrow({ where: { uuid: cashOrder } })).status, orderStatus);
        check("a paid refund has no next action", (await call("GET", `/financial/refunds/${first.uuid}`, manager)).body.data.nextAction, null);

        console.log("\nOther payment methods, and bad requests");
        const card = await sale(500, "CARD_TERMINAL");
        check("card terminal", must("card refund", await request(manager, card, 100), 201).data.nextAction, "KEY_ON_TERMINAL");
        const online = await stripeSale(900);
        check("stripe", must("online refund", await request(manager, online, 100), 201).data.nextAction, "AUTOMATIC");
        check("more than is left", outcome(await request(manager, card, 401)), "409 REFUND_AMOUNT_EXCEEDS_LIMIT");
        check("an unpaid order", outcome(await request(manager, (await newOrder(100)).uuid)), "404 NO_PAYMENT_FOUND");
        check("no such order", outcome(await request(manager, crypto.randomUUID())), "404 NOT_FOUND");
        for (const amount of [0, -5, 1.5]) check(`amount ${amount}`, outcome(await request(manager, card, amount)), "400 VALIDATION_ERROR");
        check("short reason", outcome(await request(manager, card, 1, undefined, "bad")), "400 VALIDATION_ERROR");
        check("no key", outcome(await request(manager, card, 1, null)), "400 IDEMPOTENCY_KEY_REQUIRED");

        console.log("\nTen at once, and replays");
        const busy = await sale(1000);
        const ten = await Promise.all(Array.from({ length: 10 }, () => request(manager, busy, 300)));
        check("300 ten times on 1000", ten.map(outcome).sort().join(), ["201", "201", "201", ...Array(7).fill("409 REFUND_AMOUNT_EXCEEDS_LIMIT")].join());
        check("  ...900 committed", (await prisma.refund.aggregate({ where: { orderUuid: busy }, _sum: { amount: true } }))._sum.amount, 900);
        const key = crypto.randomUUID();
        const original = must("with a key", await request(manager, busy, 50, key), 201);
        const replay = must("  ...repeated", await request(manager, busy, 50, key), 201);
        check("  ...same refund", replay.data.uuid, original.data.uuid);
        check("  ...made once", await prisma.refund.count({ where: { orderUuid: busy, amount: 50 } }), 1);
        check("  ...the key for another amount", outcome(await request(manager, busy, 20, key)), "409 IDEMPOTENCY_KEY_MISMATCH");

        console.log("\nApproval");
        const risky = await customer();
        await PaymentRestrictionService.requireManualReview({ tenantUuid, tenantUserUuid: risky.uuid, reason: "test" });
        const decide = (who: Session | undefined, uuid: string, what: "approve" | "reject", body?: unknown) =>
            call("POST", `/financial/refunds/${uuid}/${what}`, who, body);
        const parked = must("refund for a flagged customer", await request(manager, await sale(700, "CASH", risky.uuid)), 201).data;
        check("  ...waits", `${parked.status} ${parked.nextAction}`, "PENDING_APPROVAL AWAITING_APPROVAL");
        check("  ...can't be paid out yet", (await payOut(parked.uuid)).status, 409);
        check("the requester approves", outcome(await decide(manager, parked.uuid, "approve")), "403 REFUND_SELF_APPROVAL_NOT_ALLOWED");
        check("a supervisor approves", (await decide(supervisor, parked.uuid, "approve")).status, 403);
        const both = await Promise.all([decide(manager2, parked.uuid, "approve"), decide(manager2, parked.uuid, "approve")]);
        check("another manager, twice at once", both.map((r) => r.status).sort().join(), "200,409");
        check("  ...then cash", both.find((r) => r.status === 200)?.body.data.nextAction, "PAY_CASH");
        must("  ...paid out", await payOut(parked.uuid), 200);
        const riskyOrder = await sale(300, "CASH", risky.uuid);
        const doomed = must("another one", await request(manager, riskyOrder), 201).data;
        check("rejected without a reason", outcome(await decide(manager2, doomed.uuid, "reject", {})), "400 VALIDATION_ERROR");
        const rejected = must("rejected", await decide(manager2, doomed.uuid, "reject", { reason: "No receipt" }), 200).data;
        check("  ...with who and why", `${rejected.status} ${rejected.rejection.reason} ${rejected.rejection.rejectedBy === manager2.user.uuid}`, "REJECTED No receipt true");
        check("  ...then approved", outcome(await decide(manager2, doomed.uuid, "approve")), "409 REFUND_NOT_PENDING_APPROVAL");
        check("  ...its amount is free again", (await request(manager, riskyOrder, 300)).status, 201);

        console.log("\nList");
        const list = async (who: Session, query: string) => call("GET", `/financial/refunds?${query}`, who);
        const all = must("store's refunds", await list(manager, `storeUuid=${one}&limit=100`), 200).data;
        check("  ...all of them", all.length, await prisma.refund.count({ where: { storeUuid: one } }));
        const paged: string[] = [];
        for (let cursor = ""; ;) {
            const page = (await list(manager, `storeUuid=${one}&limit=4${cursor && `&cursor=${cursor}`}`)).body;
            paged.push(...page.data.map((r: any) => r.uuid));
            if (!page.nextCursor) break;
            cursor = page.nextCursor;
        }
        check("  ...the same in pages", paged.join(), all.map((r: any) => r.uuid).join());
        check("by order", (await list(manager, `storeUuid=${one}&orderUuid=${cashOrder}`)).body.data.length, 2);
        check("by status", (await list(manager, `storeUuid=${one}&status=REJECTED`)).body.data.map((r: any) => r.uuid).join(), doomed.uuid);

        // 16:30 UTC on 1 March is already 2 March in Tokyo
        const tokyo = must("a refund in Tokyo", await request(alpha.owner, await stripeSale(100, two)), 201).data.uuid;
        await prisma.refund.update({ where: { uuid: tokyo }, data: { requestedAt: new Date("2026-03-01T16:30:00Z") } });
        await prisma.refund.update({ where: { uuid: first.uuid }, data: { requestedAt: new Date("2026-03-01T16:30:00Z") } });
        const on = async (day: string) => (await list(alpha.owner, `from=${day}&to=${day}`)).body.data.map((r: any) => (r.uuid === tokyo ? "Tokyo" : "UTC")).join();
        check("1 March, each store by its own clock", await on("2026-03-01"), "UTC");
        check("2 March", await on("2026-03-02"), "Tokyo");
        check("a bad date", outcome(await list(alpha.owner, "from=01/03/2026")), "400 VALIDATION_ERROR");
        check("from after to", outcome(await list(alpha.owner, "from=2026-03-02&to=2026-03-01")), "400 VALIDATION_ERROR");

        console.log("\nWho may not");
        const target = await sale(200);
        const pending = must("a refund to try them on", await request(manager, target, 50), 201).data.uuid;
        const attempts: Array<[string, (who: Session | undefined) => Promise<Reply>]> = [
            ["list", (who) => call("GET", `/financial/refunds?storeUuid=${one}`, who)],
            ["get", (who) => call("GET", `/financial/refunds/${pending}`, who)],
            ["create", (who) => request(who, target, 10)],
            ["approve", (who) => decide(who, pending, "approve")],
            ["reject", (who) => decide(who, pending, "reject", { reason: "sneaky" })],
        ];
        for (const [name, attempt] of attempts) {
            const statuses = [];
            for (const who of [undefined, cashier, beta.owner, elsewhere]) statuses.push((await attempt(who)).status);
            check(`${name}: no token, cashier, another tenant, manager of another store`, statuses.join(), "401,403,404,403");
        }
        check("a store manager lists the whole tenant", (await list(manager, "")).status, 403);
        check("a supervisor lists the store", (await list(supervisor, `storeUuid=${one}`)).status, 403);
        check("another tenant's owner sees none of these", (await list(beta.owner, "")).body.data.length, 0);
        check("nothing was added", await prisma.refund.count({ where: { orderUuid: target } }), 1);
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-refund-api failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
