// LOCAL CHECKS: the reads a manager closes the day with
// The server's clock runs in Istanbul and the store in New York, so neither
// the server's midnight nor UTC's is the store's. Then checks, over HTTP:
//
//   1. Daily reconciliation - a closed day is found by its calendar date, an
//      unclosed one says so, the tenant overview counts the store's own
//      yesterday, bad dates are refused.
//   2. Resolving - records who signed off, validates, and drops the caches;
//      401 / 403 / 404 for no token, a cashier, another tenant.
//   3. Drawers - opened, sold on, refunded and closed short through the real
//      services: the shift report, sessions, daily summary and terminals all
//      show the count's variance; an offline sale is marked.
//   4. Top products - today's, from the store's own orders only.
//
//   pnpm tsx scripts/test-closing-day.ts
//
// Each run creates its own tenants. Exits non-zero if any check fails. Local
// databases only.
process.env.TZ = "Europe/Istanbul";
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc.js";
import timezone from "dayjs/plugin/timezone.js";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

dayjs.extend(utc);
dayjs.extend(timezone);

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
Object.assign(globalThis, { prisma: new PrismaClient({ log: [] }) });

const { default: express } = await import("express");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { default: financialRoutes } = await import("../src/routes/payment/Financial.routes.ts");
const { default: storeDashboardRoutes } = await import("../src/routes/dashboards/store.routes.ts");
const { CashDrawerService } = await import("../src/services/staff/CashDrawer.service.ts");
const { DailyReconciliationService } = await import("../src/services/payment/DailyReconciliation.service.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const TZ = "America/New_York";
const today = dayjs().tz(TZ).format("YYYY-MM-DD");
const dayBefore = (n: number) => dayjs.utc(today).subtract(n, "day").format("YYYY-MM-DD");
const YESTERDAY = dayBefore(1);
const noon = (day: string) => dayjs.tz(`${day}T12:00:00`, TZ).toDate();
let seq = 0;

async function person(name: string) {
    return prisma.user.create({ data: { phoneNumber: `+1556${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "Close" } });
}

async function business(label: string) {
    const owner = await person(`Owner${label}`);
    const tenant = await prisma.tenant.create({
        data: { name: `Close ${label} ${runId}`, slug: `close-${label}-${runId}`, email: `close-${label}-${runId}@example.test`, ownerUuid: owner.uuid },
    });
    const member = await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, role: "TENANT_ADMIN", slug: `close-${label}-owner-${runId}` } });
    const store = (name: string) => prisma.store.create({
        data: { tenantUuid: tenant.uuid, name: `Close ${name}`, slug: `close-${label}-${name}-${runId}`, city: "New York", timezone: TZ },
    });
    return { owner, tenant, member, store1: await store("one"), store2: await store("two") };
}
type Business = Awaited<ReturnType<typeof business>>;

async function staff(b: Business, name: string, role: "MANAGER" | "CASHIER") {
    const user = await person(name);
    const member = await prisma.tenantUser.create({ data: { tenantUuid: b.tenant.uuid, userUuid: user.uuid, role: "STAFF", slug: `close-${name}-${runId}` } });
    await prisma.userStore.create({
        data: { userUuid: user.uuid, tenantUserUuid: member.uuid, tenantUuid: b.tenant.uuid, storeUuid: b.store1.uuid, role, canOpenDrawer: true },
    });
    return user;
}

async function sale(b: Business, storeUuid: string, opts: {
    amount: number; orderTotal?: number; at: Date; method?: "CASH" | "CARD_TERMINAL"; status?: "COMPLETED" | "PARTIALLY_REFUNDED";
    drawerUuid?: string; snapshot?: object; product?: { uuid: string; name: string; quantity: number };
}) {
    const orderTotal = opts.orderTotal ?? opts.amount;
    const order = await prisma.order.create({
        data: {
            tenantUuid: b.tenant.uuid, storeUuid, tenantUserUuid: b.member.uuid, orderNumber: `CD-${runId}-${seq++}`,
            subtotal: orderTotal, totalAmount: orderTotal, menuVersion: 1, pricingSnapshot: {}, status: "COMPLETED", createdAt: opts.at,
            ...(opts.product && {
                items: {
                    create: {
                        tenantUuid: b.tenant.uuid, productUuid: opts.product.uuid, productName: opts.product.name, basePrice: 100,
                        quantity: opts.product.quantity, unitPrice: 100, subtotal: opts.amount, finalPrice: opts.amount,
                    },
                },
            }),
        },
    });
    return prisma.payment.create({
        data: {
            tenantUuid: b.tenant.uuid, storeUuid, orderUuid: order.uuid, amount: opts.amount, currency: "USD", subtotal: opts.amount, tax: 0,
            paymentFlow: "CASHIER", paymentMethod: opts.method ?? "CASH", status: opts.status ?? "COMPLETED", processedAt: opts.at,
            drawerUuid: opts.drawerUuid, snapshot: opts.snapshot ?? {}, orderSnapshot: {}, pricingRules: {},
        },
    });
}

async function main() {
    const db = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
    if (!["localhost", "127.0.0.1", "::1"].includes(db.hostname)) throw new Error(`Refusing non-local database "${db.hostname}"`);
    console.log(`Database ${db.hostname}${db.pathname}, server clock ${process.env.TZ}, store clock ${TZ}`);

    const a = await business("a");
    const other = await business("b");
    const manager = await staff(a, "Manager", "MANAGER");
    const cashier = await staff(a, "Cashier", "CASHIER");

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/financial", financialRoutes);
    app.use("/api/dashboards/store", storeDashboardRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const call = async (who: { user: { uuid: string; globalRole: string; tokenVersion: number }; tenantUuid: string } | null, path: string, body?: object) => {
        const token = who && signAccessToken({
            userUuid: who.user.uuid, role: who.user.globalRole as Parameters<typeof signAccessToken>[0]["role"],
            tenantUuid: who.tenantUuid, tokenVersion: who.user.tokenVersion,
        });
        const res = await fetch(base + path, {
            method: body ? "POST" : "GET",
            headers: {
                "Content-Type": "application/json",
                ...(who && { Authorization: `Bearer ${token}`, "x-tenant-uuid": who.tenantUuid }),
            },
            body: body && JSON.stringify(body),
        });
        const json = await res.json();
        return { status: res.status, data: json.data, code: json.error?.code as string | undefined };
    };
    const asManager = { user: manager, tenantUuid: a.tenant.uuid };
    const asCashier = { user: cashier, tenantUuid: a.tenant.uuid };
    const asOwner = { user: a.owner, tenantUuid: a.tenant.uuid };
    const asOther = { user: other.owner, tenantUuid: other.tenant.uuid };
    const s1 = a.store1.uuid;
    const recon = "/api/financial/reconciliation";
    const drawers = "/api/financial/drawer-reports";

    try {
        console.log("\n1. Daily reconciliation");
        await sale(a, s1, { amount: 800, orderTotal: 1000, at: noon(YESTERDAY) }); // 200 short
        const row = await DailyReconciliationService.reconcileStoreDay(s1, YESTERDAY);
        const daily = await call(asManager, `${recon}/stores/${s1}/daily?date=${YESTERDAY}`);
        check("closed day found by its date", `${daily.status} ${daily.data.uuid}`, `200 ${row.uuid}`);
        check("  ...gross / net / variance", `${daily.data.grossCollected}/${daily.data.netCollected}/${daily.data.totalVariance}`, "800/800/-200");
        const open = await call(asManager, `${recon}/stores/${s1}/daily`);
        check("no date: the store's today, not closed yet", `${open.data.status} ${open.data.date} ${open.data.timezone}`, `NOT_AVAILABLE ${today}T00:00:00.000Z ${TZ}`);
        const bad = await call(asManager, `${recon}/stores/${s1}/daily?date=yesterday`);
        check("a date that isn't one", `${bad.status} ${bad.code}`, "400 VALIDATION_ERROR");
        const overview = await call(asOwner, `${recon}/overview`);
        check("tenant overview: yesterday where the store is", `${overview.data.yesterday.storesReconciled} ${overview.data.yesterday.totalRevenue} ${overview.data.unresolved}`, "1 800 1");
        const history = await call(asManager, `${recon}/stores/${s1}/history?days=7`);
        check("history names the report to resolve", history.data.reports[0]?.uuid, row.uuid);

        console.log("\n2. Resolving");
        const resolve = `${recon}/${row.uuid}/resolve`;
        const answer = { resolution: "EXPLAINED", resolutionNotes: "Till rang the wrong size" };
        check("no token", (await call(null, resolve, answer)).status, 401);
        check("cashier", (await call(asCashier, resolve, answer)).status, 403);
        check("another tenant", (await call(asOther, resolve, answer)).status, 404);
        const short = await call(asManager, resolve, { ...answer, resolutionNotes: "short" });
        check("notes too short", `${short.status} ${short.code}`, "400 VALIDATION_ERROR");
        check("unknown resolution", (await call(asManager, resolve, { ...answer, resolution: "IGNORED" })).status, 400);
        const resolved = await call(asManager, resolve, answer);
        check("manager resolves it", `${resolved.status} ${resolved.data.status}`, "200 RESOLVED");
        const stored = await prisma.dailyReconciliation.findUniqueOrThrow({ where: { uuid: row.uuid } });
        check("  ...with their name on it", stored.resolvedBy, manager.uuid);
        check("  ...history shows it at once", (await call(asManager, `${recon}/stores/${s1}/history?days=7`)).data.reports[0]?.status, "RESOLVED");
        check("  ...and the overview", (await call(asOwner, `${recon}/overview`)).data.unresolved, 0);

        console.log("\n3. Drawers");
        const drawer = await CashDrawerService.openDrawer({
            tenantUuid: a.tenant.uuid, storeUuid: s1, userUuid: cashier.uuid, openedBy: cashier.uuid, startingCash: 10_000, terminalId: "T1",
        });
        const now = new Date();
        await sale(a, s1, { amount: 1000, at: now, drawerUuid: drawer.uuid });
        await sale(a, s1, { amount: 700, at: now, drawerUuid: drawer.uuid, method: "CARD_TERMINAL" });
        const part = await sale(a, s1, { amount: 2000, at: now, drawerUuid: drawer.uuid, status: "PARTIALLY_REFUNDED" });
        await prisma.refund.create({
            data: {
                tenantUuid: a.tenant.uuid, storeUuid: s1, orderUuid: part.orderUuid, paymentUuid: part.uuid, amount: 500, currency: "USD", type: "PARTIAL",
                status: "COMPLETED", reason: "test", provider: "CASH", snapshot: {}, processedAt: now, cashDrawerUuid: drawer.uuid,
            },
        });
        await sale(a, s1, {
            amount: 400, at: now, drawerUuid: drawer.uuid,
            snapshot: { offlineCapture: { collectedAmount: 350, amountTendered: 350, changeGiven: 0, soldAt: now.toISOString(), cashierUserUuid: cashier.uuid, variance: -50 } },
        });
        // 10000 + 1000 + 2000 + 400 - 500 = 12900
        const shift = `${drawers}/${drawer.uuid}/shift`;
        const midShift = (await call(asManager, shift)).data;
        check("still open: opening / refunds / expected so far", `${midShift.balances.openingBalance}/${midShift.balances.cashRefunds}/${midShift.balances.expectedCash}`, "10000/500/12900");
        check("  ...not counted, rather than balanced", `${midShift.variance.status} ${midShift.variance.cashVariance}`, "NOT_COUNTED null");

        await CashDrawerService.closeDrawer({ tenantUuid: a.tenant.uuid, drawerUuid: drawer.uuid, actualCash: 10_900, closedBy: cashier.uuid, actorIsSupervisor: false });
        const report = (await call(asManager, shift)).data;
        check("closed 2000 short", `${report.variance.status} ${report.balances.cashVariance} ${report.variance.approved}`, "SIGNIFICANT_VARIANCE -2000 false");
        check("  ...opening / expected / counted", `${report.balances.openingBalance}/${report.balances.expectedCash}/${report.balances.actualCash}`, "10000/12900/10900");
        check("  ...session has a start and an end", `${!!report.session.sessionStart} ${!!report.session.sessionEnd}`, "true true");
        check("  ...refunded sale still listed (cash / card)", `${report.transactions.cash.count}:${report.transactions.cash.total} ${report.transactions.card.total}`, "3:3400 700");
        check("  ...offline sale: count and variance", `${report.transactions.offline.count} ${report.transactions.offline.variance}`, "1 -50");
        check("  ...and marked in the log", report.transactionLog.filter((t: { offlineSale: unknown }) => t.offlineSale).length, 1);
        check("shift report: cashier", (await call(asCashier, shift)).status, 403);
        check("shift report: another tenant", (await call(asOther, shift)).status, 404);

        const sessions = async () => (await call(asManager, `${drawers}/stores/${s1}/sessions`)).data;
        const listed = await sessions();
        check("sessions list has it", `${listed.sessions.length} ${listed.sessions[0]?.cashVariance} ${listed.sessions[0]?.cashSalesCount}/${listed.sessions[0]?.cardSalesCount}`, "1 -2000 3/1");
        check("  ...waiting for approval", `${listed.summary.awaitingApproval} ${listed.summary.sessionsWithVariance}`, "1 1");
        const summary = (await call(asManager, `${drawers}/stores/${s1}/daily`)).data;
        check("daily summary: the store's today", `${summary.date} ${summary.drawers.length} ${summary.summary.totalCashVariance}`, `${today}T00:00:00.000Z 1 -2000`);
        check("  ...yesterday has none", (await call(asManager, `${drawers}/stores/${s1}/daily?date=${YESTERDAY}`)).data.drawers.length, 0);
        const terminals = (await call(asManager, `${drawers}/stores/${s1}/terminals`)).data;
        check("terminals: sales and variance", `${terminals[0]?.terminalId} ${terminals[0]?.totalTransactions} ${terminals[0]?.totalVariance}`, "T1 4 2000");

        await CashDrawerService.approveCashVariance({ tenantUuid: a.tenant.uuid, drawerUuid: drawer.uuid, approvedBy: manager.uuid });
        const after = await sessions();
        check("approved: the list shows it at once", `${after.sessions[0]?.status} ${after.sessions[0]?.varianceApproved} ${after.summary.awaitingApproval}`, "CLOSED true 0");

        console.log("\n4. Top products");
        const category = await prisma.category.create({ data: { tenantUuid: a.tenant.uuid, storeUuid: s1, name: `Close ${runId}`, slug: `close-${runId}` } });
        const product = (name: string) => prisma.product.create({
            data: { tenantUuid: a.tenant.uuid, storeUuid: s1, categoryUuid: category.uuid, name, basePrice: 100 },
        });
        const latte = await product("Latte"), tea = await product("Tea");
        const midnight = dayjs.tz(`${today}T00:00:00`, TZ).toDate();
        const item = (p: { uuid: string; name: string }, quantity: number) => ({ uuid: p.uuid, name: p.name, quantity });
        await sale(a, s1, { amount: 300, at: midnight, product: item(latte, 3) });
        await sale(a, s1, { amount: 200, at: midnight, product: item(latte, 2) });
        await sale(a, s1, { amount: 100, at: midnight, product: item(tea, 1) });
        await sale(a, s1, { amount: 900, at: new Date(midnight.getTime() - 60_000), product: item(tea, 9) }); // yesterday
        await sale(a, a.store2.uuid, { amount: 700, at: midnight, product: item(latte, 7) });                  // the other store
        const tomorrow = dayjs.tz(`${dayBefore(-1)}T00:00:00`, TZ).toDate();
        const top = await call(asManager, `/api/dashboards/store/${s1}/products?dateFrom=${midnight.toISOString()}&dateTo=${tomorrow.toISOString()}`);
        check("today, this store, most sold first",
            top.data.map((t: { product: { name: string }; quantitySold: number; revenue: number }) => `${t.product.name}:${t.quantitySold}:${t.revenue}`).join(" "), "Latte:5:500 Tea:1:100");
        check("top products: cashier", (await call(asCashier, `/api/dashboards/store/${s1}/products`)).status, 403);
    } finally {
        server.close();
    }
}

let exitCode = 0;
try {
    await main();
    console.log(failures === 0 ? "\nAll closing-the-day checks passed" : `\n${failures} check(s) FAILED`);
    exitCode = failures === 0 ? 0 : 1;
} catch (error) {
    console.error("\nClosing-the-day test crashed:", error);
    exitCode = 1;
} finally {
    await prisma.$disconnect();
    fakeUpstash?.close();
}
process.exit(exitCode);
