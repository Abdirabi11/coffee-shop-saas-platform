// LOCAL JOBS AND MENU SNAPSHOT CHECKS
// Menu snapshots: unchanged menus reuse the active one, changes and reverts
// make new versions, concurrent changes leave one active, nothing crosses
// stores or tenants, and online and synced orders record the version. Then
// the five repaired jobs on known data. Every run creates its own tenants
// (left behind, tagged with the run id).
//
//   npx tsx scripts/test-jobs-snapshots.ts
//
// Exits non-zero if any check fails. Local databases only.
import "dotenv/config";
import crypto from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) throw new Error(`Refusing to run against non-local database host "${dbHost}"`);

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: prisma } = await import("../src/config/prisma.ts");
const { logger } = await import("../src/infrastructure/observability/Logger.ts");
const { MenuSnapshotService } = await import("../src/services/menu/menuSnapshot.service.ts");
const { MenuCacheService } = await import("../src/services/menu/menuCache.service.ts");
const { MenuService } = await import("../src/services/menu/menu.service.ts");
const { OrderCommandService } = await import("../src/services/order/OrderCommand.service.ts");
const { OrderSyncService } = await import("../src/services/sync/OrderSync.service.ts");
const { CashDrawerReminderJob } = await import("../src/jobs/Payment/CashDrawerReminder.job.ts");
const { AnalyticsSnapshotCleanupJob } = await import("../src/jobs/Analytics/Analyticssnapshotcleanup.job.ts");
const { MenuCacheWarmupJob } = await import("../src/jobs/Product/menuCacheWarmup.job.ts");
const { WebhookMonitoringJob } = await import("../src/jobs/webhook/WebhookMonitoring.job.ts");
const { ProductMetricsCalculationJob } = await import("../src/jobs/Product/productMetricsCalculation.job.ts");
const { DailyReconciliationService } = await import("../src/services/payment/DailyReconciliation.service.ts");
const { scheduledJobs } = await import("../src/jobs/scheduler.ts");
const { storeLocalTime } = await import("../src/utils/date.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
let seq = 0;
const HOUR = 60 * 60 * 1000;

async function business(label: string) {
    const slug = `jobs-${label}-${runId}`;
    const user = await prisma.user.create({ data: { phoneNumber: `+1555${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: label, lastName: "jobs" } });
    const tenant = await prisma.tenant.create({ data: { name: slug, slug, email: `${slug}@example.test`, ownerUuid: user.uuid } });
    const member = await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: user.uuid, role: "TENANT_ADMIN", slug } });
    return { tenantUuid: tenant.uuid, userUuid: user.uuid, memberUuid: member.uuid };
}
type Business = Awaited<ReturnType<typeof business>>;

async function shop({ tenantUuid, userUuid, memberUuid }: Business, timezone = "UTC") {
    const store = await prisma.store.create({ data: { tenantUuid, name: "jobs", slug: `jobs-${runId}-${seq++}`, city: "Mogadishu", timezone } });
    const storeUuid = store.uuid;
    await prisma.storeOpeningHour.createMany({
        data: (["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"] as const).map((dayOfWeek) => ({ tenantUuid, storeUuid, dayOfWeek, periods: [], is24Hours: true })),
    });
    await prisma.userStore.create({ data: { userUuid, tenantUserUuid: memberUuid, tenantUuid, storeUuid, role: "CASHIER" } });
    const category = await prisma.category.create({ data: { tenantUuid, storeUuid, name: "Coffee", slug: "coffee" } });
    const product = await prisma.product.create({ data: { tenantUuid, storeUuid, categoryUuid: category.uuid, name: "Latte", basePrice: 350 } });
    return { tenantUuid, storeUuid, categoryUuid: category.uuid, productUuid: product.uuid };
}
type Shop = Awaited<ReturnType<typeof shop>>;

const snap = (s: Shop, reason = "PRODUCT_UPDATED") => MenuSnapshotService.createSnapshot({ tenantUuid: s.tenantUuid, storeUuid: s.storeUuid, reason });
const price = (s: Shop, basePrice: number) => prisma.product.update({ where: { uuid: s.productUuid }, data: { basePrice } });
const active = (s: Shop) => prisma.menuSnapshot.findMany({ where: { storeUuid: s.storeUuid, isActive: true } });
const errorOf = (p: Promise<unknown>) => p.then(() => "none", (e) => e.message);

async function snapshots(one: Business, other: Business) {
    console.log("\nMenu snapshots");
    const a = await shop(one);
    const first = await snap(a, "CATEGORY_CREATED");
    check("first version", first.version, 1);
    check("  ...a reason the enum lacks is MENU_UPDATE", first.reason, "MENU_UPDATE");
    check("  ...with the original kept", first.triggerEvent, "CATEGORY_CREATED");
    check("same menu, same snapshot", (await snap(a)).uuid, first.uuid);

    await price(a, 400);
    const second = await snap(a, "PRICE_CHANGE");
    check("price change", `${second.version} ${second.reason} ${second.snapshotType}`, "2 PRICE_CHANGE AUTO_ON_CHANGE");
    check("  ...links to the version before", second.previousVersionUuid, first.uuid);
    check("  ...which has ended", !!(await prisma.menuSnapshot.findUniqueOrThrow({ where: { uuid: first.uuid } })).validUntil, true);
    const diff = await prisma.menuDiff.findFirst({ where: { toSnapshotUuid: second.uuid } });
    check("  ...diff records the increase", (diff?.priceIncreases as any)?.[0]?.difference, 50);

    await price(a, 350);
    const third = await snap(a);
    check("back to the old price is a new version", third.version, 3);
    check("  ...with the old content", third.contentHash, first.contentHash);
    check("  ...and one active", (await active(a)).map((s) => s.version).join(), "3");

    const group = await prisma.optionGroup.create({
        data: { tenantUuid: a.tenantUuid, storeUuid: a.storeUuid, name: "Milk", options: { create: [{ name: "Oat", extraCost: 50, trackInventory: true, currentStock: 9 }, { name: "Soy" }] } },
        include: { options: true },
    });
    const fourth = await snap(a);
    check("an option group", `${fourth.version} ${fourth.totalOptions}`, "4 2");
    await prisma.option.update({ where: { uuid: group.options[0].uuid }, data: { currentStock: 8 } });
    check("option stock isn't a menu change", (await snap(a)).version, 4);
    await prisma.product.update({ where: { uuid: a.productUuid }, data: { isDeleted: true } });
    check("a deleted product leaves the menu", (await snap(a)).totalProducts, 0);
    await prisma.product.update({ where: { uuid: a.productUuid }, data: { isDeleted: false } });

    console.log("\nConcurrent changes");
    const b = await shop(one);
    const same = await Promise.all(Array.from({ length: 5 }, () => snap(b)));
    check("5 at once, one menu: snapshots", new Set(same.map((s) => s.uuid)).size, 1);
    await Promise.all([410, 420, 430, 440, 450].map((p) => price(b, p).then(() => snap(b))));
    const versions = await prisma.menuSnapshot.findMany({ where: { storeUuid: b.storeUuid }, orderBy: { version: "asc" } });
    check("5 changes at once: versions have no gaps", versions.every((v, i) => v.version === i + 1), true);
    check("  ...one active", (await active(b)).length, 1);
    const now = await prisma.product.findUniqueOrThrow({ where: { uuid: b.productUuid } });
    check("  ...holding the price now charged", ((await active(b))[0].products as any)[0].basePrice, now.basePrice);

    console.log("\nOther stores and tenants");
    // Two empty menus hash the same
    const empty = async (owner: Business) => {
        const s = await shop(owner);
        await prisma.product.delete({ where: { uuid: s.productUuid } });
        await prisma.category.delete({ where: { uuid: s.categoryUuid } });
        return { shop: s, snapshot: await snap(s) };
    };
    const [x, y, z] = [await empty(one), await empty(one), await empty(other)];
    check("identical menus", new Set([x, y, z].map((e) => e.snapshot.contentHash)).size, 1);
    check("  ...one snapshot each", new Set([x, y, z].map((e) => e.snapshot.uuid)).size, 3);
    check("  ...in their own stores", [x, y, z].every((e) => e.snapshot.storeUuid === e.shop.storeUuid && e.snapshot.tenantUuid === e.shop.tenantUuid), true);
    check("a store of another tenant", await errorOf(snap({ ...a, tenantUuid: other.tenantUuid })), "STORE_NOT_FOUND");
    check("  ...has no version for its orders", (await MenuSnapshotService.versionForOrder({ tenantUuid: other.tenantUuid, storeUuid: a.storeUuid })).menuSnapshotUuid, null);

    await price(a, 375);
    await MenuCacheService.invalidate({ tenantUuid: a.tenantUuid, storeUuid: a.storeUuid, reason: "PRODUCT_UPDATED" });
    let current = (await active(a))[0];
    for (let i = 0; i < 200 && (current?.products as any)?.[0]?.basePrice !== 375; i++) {
        await new Promise((resolve) => setTimeout(resolve, 50));
        current = (await active(a))[0];
    }
    check("a menu edit makes the snapshot itself", (current.products as any)[0]?.basePrice, 375);
    check("cache stats answer", (await MenuCacheService.getStats(a.storeUuid)).currentVersion, 1);
    return a;
}

async function orders(one: Business, a: Shop) {
    console.log("\nOrders");
    const items = (s: Shop) => [{ productUuid: s.productUuid, quantity: 1 }];
    const recorded = async (uuid?: string) => {
        const o = await prisma.order.findUniqueOrThrow({ where: { uuid }, select: { menuSnapshotUuid: true, menuVersion: true } });
        return `${o.menuSnapshotUuid} v${o.menuVersion}`;
    };
    const online = async (s: Shop) => {
        const placed: any = await OrderCommandService.createOrder({ tenantUuid: s.tenantUuid, storeUuid: s.storeUuid, tenantUserUuid: one.memberUuid, orderType: "TAKEAWAY", items: items(s), idempotencyKey: crypto.randomUUID() } as any);
        return recorded(placed.uuid ?? placed.order?.uuid);
    };
    const synced = async (s: Shop) => {
        const at = new Date().toISOString();
        const res = await OrderSyncService.syncFromClient({
            tenantUuid: s.tenantUuid, tenantUserUuid: one.memberUuid, userUuid: one.userUuid, deviceId: "till", operation: "CREATE",
            clientOrder: { clientOrderUuid: crypto.randomUUID(), storeUuid: s.storeUuid, orderType: "TAKEAWAY", items: items(s) as any, status: "PENDING", createdAt: at, lastModifiedAt: at },
        });
        if (!res.success) throw new Error(`sync failed: ${res.error}`);
        return recorded(res.serverOrderUuid);
    };
    const [current] = await active(a);
    const expected = `${current.uuid} v${current.version}`;
    check("the version isn't the fallback", current.version > 1, true);
    check("online order", await online(a), expected);
    check("synced order", await synced(a), expected);

    const bare = await shop(one);
    const warnings: string[] = [];
    const warn = logger.warn;
    logger.warn = ((entry: any) => void warnings.push(entry.msg)) as any;
    try {
        check("no snapshot, online", await online(bare), "null v1");
        check("no snapshot, synced", await synced(bare), "null v1");
    } finally {
        logger.warn = warn;
    }
    check("  ...both warned about", warnings.filter((m) => m.includes("no active snapshot")).length, 2);
}

async function drawerReminder(one: Business) {
    console.log("\nCashDrawerReminder");
    const s = await shop(one, "Pacific/Auckland");
    const at = (hours: number) => new Date(Date.now() - hours * HOUR);
    const open = (data: object) => prisma.cashDrawer.create({ data: { tenantUuid: s.tenantUuid, storeUuid: s.storeUuid, status: "OPEN", ...data } });
    await open({ terminalId: "T1", sessionStart: at(15), openedAt: at(15) });
    const unset = await open({ terminalId: "T2", openedAt: at(20) });
    await open({ terminalId: "T3", openedAt: at(2) });
    await open({ terminalId: "T4", openedAt: at(20), status: "CLOSED" });
    const alerts = () => prisma.adminAlert.findMany({ where: { storeUuid: s.storeUuid }, orderBy: { message: "asc" } });

    await CashDrawerReminderJob.run();
    check("one alert per drawer open over 12 hours", (await alerts()).map((x) => x.message).join("; "), "Terminal T1 has been open for 15 hours; Terminal T2 has been open for 20 hours");
    await CashDrawerReminderJob.run();
    check("again the same day", (await alerts()).length, 2);

    // The store's midnight, not the server's
    const today = DailyReconciliationService.localDayWindow("Pacific/Auckland", storeLocalTime(new Date(), "Pacific/Auckland").date);
    const groupKey = `DRAWER_OPEN_TOO_LONG:${unset.uuid}`;
    await prisma.adminAlert.updateMany({ where: { tenantUuid: s.tenantUuid, groupKey }, data: { createdAt: new Date(today.start.getTime() + 1000) } });
    await CashDrawerReminderJob.run();
    check("raised just after the store's midnight still counts", (await alerts()).length, 2);
    await prisma.adminAlert.updateMany({ where: { tenantUuid: s.tenantUuid, groupKey }, data: { createdAt: new Date(today.start.getTime() - 1000) } });
    await CashDrawerReminderJob.run();
    check("raised just before it doesn't", (await alerts()).length, 3);
}

async function analyticsCleanup(one: Business) {
    console.log("\nAnalyticsSnapshotCleanup");
    const ago = (days: number) => new Date(Date.now() - days * 24 * HOUR);
    const row = (type: "REVENUE" | "PRODUCTS", days: number, extra: object = {}) => prisma.analyticsSnapshot.create({
        data: { tenantUuid: one.tenantUuid, type, granularity: "DAILY", periodStart: ago(days), periodEnd: ago(days - 1), metrics: {}, ...extra },
    });
    await row("REVENUE", 600); // kept 18 months
    await row("REVENUE", 400);
    await row("PRODUCTS", 400); // kept 12
    await row("PRODUCTS", 10, { status: "FAILED", createdAt: ago(8) });
    await row("PRODUCTS", 5, { status: "FAILED" });
    const result = await AnalyticsSnapshotCleanupJob.execute();
    check("no type failed", result.failed, 0);
    const left = await prisma.analyticsSnapshot.findMany({ where: { tenantUuid: one.tenantUuid }, orderBy: { periodStart: "asc" } });
    check("left: in retention, and a recent failure", left.map((r) => `${r.type} ${r.status}`).join("; "), "REVENUE COMPLETED; PRODUCTS FAILED");
}

async function cacheWarmup() {
    console.log("\nMenuCacheWarmup");
    const stores = await prisma.store.count({ where: { active: true } });
    const real = MenuService.getStoreMenu;
    let running = 0, peak = 0, calls = 0, broken = "";
    MenuService.getStoreMenu = (async (input: any) => {
        calls++;
        peak = Math.max(peak, ++running);
        broken ||= input.storeUuid;
        await new Promise((resolve) => setTimeout(resolve, 5));
        running--;
        if (input.storeUuid === broken) throw new Error("boom");
    }) as any;
    try {
        const result = await MenuCacheWarmupJob.run();
        check("every active store but the broken one", result.warmedUp, stores - 1);
        check("  ...which is counted", result.failed, 1);
        check("  ...both variants of each", calls, stores * 2 - 1);
        check("at most 5 at once", peak, 5);
    } finally {
        MenuService.getStoreMenu = real;
    }
}

async function webhookMonitoring(other: Business) {
    console.log("\nWebhookMonitoring");
    const { tenantUuid } = other;
    const hook = async (failed: number) => {
        const name = `jobs-${runId}-${seq++}`;
        const url = `https://example.test/${name}`;
        const webhook = await prisma.webhook.create({ data: { tenantUuid, name, url, secret: "s", secretHash: "h", createdBy: other.userUuid, eventTypes: [] } });
        await prisma.webhookDelivery.createMany({
            data: Array.from({ length: 10 }, (_, i) => ({
                tenantUuid, webhookUuid: webhook.uuid, eventType: "ORDER_CREATED" as const, eventUuid: crypto.randomUUID(), eventSource: "test", payload: {}, payloadSize: 2,
                targetUrl: url, signature: "s", requestUrl: url, requestHeaders: {}, requestBody: {}, status: i < failed ? ("FAILED" as const) : ("SUCCEEDED" as const),
            })),
        });
        return webhook.uuid;
    };
    const bad = await hook(6);
    await hook(5); // 50% isn't over 50%
    const alerts = () => prisma.adminAlert.findMany({ where: { tenantUuid }, orderBy: { createdAt: "asc" } });

    await WebhookMonitoringJob.run();
    const [alert] = await alerts();
    check("alerts", (await alerts()).length, 1);
    check("  ...for the failing webhook", `${alert?.alertType} ${alert?.status} ${(alert?.context as any)?.webhookUuid === bad}`, "INTEGRATION_FAILED ACTIVE true");
    await prisma.adminAlert.update({ where: { uuid: alert.uuid }, data: { status: "ACKNOWLEDGED", createdAt: new Date(Date.now() - 72 * HOUR) } });
    await WebhookMonitoringJob.run();
    check("still open days later: no second one", (await alerts()).map((x) => x.duplicateCount).join(), "1");
    await prisma.adminAlert.update({ where: { uuid: alert.uuid }, data: { status: "RESOLVED" } });
    await WebhookMonitoringJob.run();
    check("once resolved, it is raised again", (await alerts()).length, 2);
    await prisma.webhook.updateMany({ where: { tenantUuid }, data: { isActive: false } });

    await prisma.webhookOutbox.createMany({ data: Array.from({ length: 1001 }, () => ({ tenantUuid, eventType: "T", payload: {} })) });
    await prisma.webhookDeadLetter.createMany({ data: Array.from({ length: 101 }, () => ({ provider: runId, eventUuid: "e", eventType: "T", payload: {}, errorMessage: "e" })) });
    try {
        await WebhookMonitoringJob.run();
        await WebhookMonitoringJob.run();
    } finally {
        // Ours only: left behind they would trip the job for everyone
        await prisma.webhookOutbox.deleteMany({ where: { tenantUuid } });
        await prisma.webhookDeadLetter.deleteMany({ where: { provider: runId } });
    }
    check("backlog: one alert to the tenant that has it", (await alerts()).filter((x) => x.groupKey === "WEBHOOK_OUTBOX_BACKLOG").length, 1);

    const real = prisma.webhook.findMany;
    (prisma.webhook as any).findMany = () => Promise.reject(new Error("boom"));
    check("a failed run is reported as failed", await errorOf(WebhookMonitoringJob.run()), "boom");
    (prisma.webhook as any).findMany = real;
}

async function productMetrics(one: Business) {
    console.log("\nProductMetricsCalculation");
    const tz = "Pacific/Auckland";
    const s = await shop(one, tz);
    const { tenantUuid, storeUuid, productUuid, categoryUuid } = s;
    const unsold = await prisma.product.create({ data: { tenantUuid, storeUuid, categoryUuid, name: "Mocha", basePrice: 500 } });
    await prisma.inventoryItem.create({ data: { tenantUuid, storeUuid, productUuid, currentStock: 7, availableStock: 4, reservedStock: 3 } });
    const localDate = DailyReconciliationService.previousLocalDate(tz);
    const day = DailyReconciliationService.localDayWindow(tz, localDate);

    const sale = async (createdAt: Date, lines: Array<[number, number, number]>, status: "COMPLETED" | "CANCELLED" = "COMPLETED") => {
        const total = lines.reduce((sum, [, , net]) => sum + net, 0);
        return prisma.order.create({
            data: {
                tenantUuid, storeUuid, tenantUserUuid: one.memberUuid, orderNumber: `JOBS-${runId}-${seq++}`, subtotal: total, totalAmount: total, menuVersion: 1, pricingSnapshot: {}, status, createdAt,
                items: { create: lines.map(([quantity, subtotal, finalPrice]) => ({ tenantUuid, productUuid, productName: "Latte", basePrice: 350, unitPrice: 350, quantity, subtotal, finalPrice, discountAmount: subtotal - finalPrice })) },
            },
        });
    };
    await sale(day.start, [[2, 700, 650], [1, 350, 350]]); // one order, two lines
    const last = await sale(new Date(day.end.getTime() - 1), [[1, 400, 300]]);
    await sale(new Date(day.start.getTime() - 1), [[9, 3150, 3150]]);
    await sale(day.end, [[9, 3150, 3150]]);
    await sale(day.start, [[9, 3150, 3150]], "CANCELLED");

    const opts = { storeUuids: [storeUuid], localDate };
    const soon = new Date(day.end.getTime() + 4 * HOUR);
    const row = async (uuid = productUuid) => {
        const m = await prisma.productDailyMetrics.findUnique({ where: { tenantUuid_productUuid_storeUuid_date: { tenantUuid, productUuid: uuid, storeUuid, date: day.dateKey } } });
        return m && `sold ${m.quantitySold} in ${m.ordersCount}, ${m.revenueGross}/${m.revenueNet}, avg ${m.avgSellingPrice}, stock ${m.stockAtEnd}`;
    };
    check("result", JSON.stringify(await ProductMetricsCalculationJob.run(soon, opts)), '{"computed":1,"failed":0}');
    check("the store's local day", await row(), "sold 4 in 2, 1450/1300, avg 363, stock 7");
    check("a product that didn't sell", await row(unsold.uuid), "sold 0 in 0, 0/0, avg 0, stock null");

    await prisma.order.update({ where: { uuid: last.uuid }, data: { status: "CANCELLED" } });
    await prisma.inventoryItem.updateMany({ where: { storeUuid, productUuid }, data: { currentStock: 2 } });
    await ProductMetricsCalculationJob.run(new Date(soon.getTime() + 24 * HOUR), opts);
    check("recomputed a day later: new sales, that day's stock", await row(), "sold 3 in 1, 1050/1000, avg 350, stock 7");
    check("  ...in place", await prisma.productDailyMetrics.count({ where: { storeUuid } }), 2);
}

async function main() {
    console.log(`Run ${runId}`);
    const one = await business("one");
    const other = await business("other");
    const store = await snapshots(one, other);
    await orders(one, store);
    await drawerReminder(one);
    await analyticsCleanup(one);
    await cacheWarmup();
    await webhookMonitoring(other);
    await productMetrics(one);

    console.log("\nScheduler");
    const names = scheduledJobs().map((j) => j.jobName);
    check("the five jobs and MenuSnapshotJob are registered",
        ["CashDrawerReminderJob", "AnalyticsSnapshotCleanupJob", "MenuCacheWarmupJob", "WebhookMonitoringJob", "ProductMetricsCalculationJob", "MenuSnapshotJob"].every((n) => names.includes(n)), true);
    check("billing enforcement isn't", names.filter((n) => /invoice|overdue|suspend/i.test(n)).join(), "");

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-jobs-snapshots failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
