// LOCAL CHECKS: selling offline and syncing it later (P1.6)
// Serves the real routers on a throwaway port and calls them over HTTP.
//
// Covers: the POS catalog (schedules, ETag, who may read it); who an offline
// entry may name; offline sales of things out of stock, disabled or deleted;
// one bad entry in a batch; replays; the cash payment behind an offline sale
// after a price change, down to the drawer count; handed-over orders;
// auto-cancel and the unpaid alert; stock when the reservation has lapsed.
//
//   npx tsx scripts/test-offline.ts
//
// Each run creates its own tenants. Exits non-zero if any check fails. Local
// databases only.
import "dotenv/config";
import crypto from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient, type Prisma, type StoreRole } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
    throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
}

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
// The cancel jobs work through every tenant's stale orders. While they run
// here they are shown this run's tenant only, not the rest of the database.
let onlyTenant: string | undefined;
(globalThis as any).prisma ??= new PrismaClient({ log: [] }).$extends({
    query: {
        order: {
            findMany: ({ args, query }) => query(onlyTenant ? { ...args, where: { AND: [args.where ?? {}, { tenantUuid: onlyTenant }] } } : args),
        },
    },
});

const { default: express } = await import("express");
const { default: bcrypt } = await import("bcrypt");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { default: posRoutes } = await import("../src/routes/pos/pos.routes.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");
const { default: cashierRoutes } = await import("../src/routes/payment/CashierPayment.routes.ts");
const { registerEventHandlers } = await import("../src/events/registerEvents.ts");
const { bumpCacheVersion } = await import("../src/infrastructure/cache/cacheVersion.ts");
const { MenuService } = await import("../src/services/menu/menu.service.ts");
const { AutoCancelOrdersJob } = await import("../src/jobs/Order/autoCancelOrders.job.ts");
const { OrderCancellationService } = await import("../src/services/order/OrderCancellation.service.ts");
const { InventoryOrderService } = await import("../src/services/inventory/InventoryOrder.service.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
let seq = 0;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

registerEventHandlers(); // stock follows the payment event
const app = express();
app.use(errorEnvelope);
app.use(express.json());
app.use("/api/pos", posRoutes);
app.use("/api/staff", staffRoutes);
app.use("/api/order", orderRoutes);
app.use("/api/cashier", cashierRoutes);
app.use(errorHandler);
const server = http.createServer(app);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;

type Reply = { status: number; body: any; etag: string | null };
async function call(method: string, path: string, token?: string, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`http://${host}/api${path}`, {
        method,
        headers: { ...(token && { Authorization: `Bearer ${token}` }), ...(body !== undefined && { "Content-Type": "application/json" }), ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null), etag: res.headers.get("etag") };
}
const answer = (r: Reply) => `${r.status} ${r.body?.error?.code ?? "ok"}`;
async function until(done: () => Promise<boolean>, ms = 5000) {
    for (const end = Date.now() + ms; Date.now() < end; ) {
        if (await done()) return true;
        await new Promise((r) => setTimeout(r, 25));
    }
    return false;
}

type Person = { userUuid: string; tenantUserUuid: string; token: string };

async function business(label: string) {
    const newUser = (name: string) => prisma.user.create({
        data: { phoneNumber: `+1888${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "Off", pinHash: bcrypt.hashSync("1234", 4) },
    });
    const owner = await newUser("Owner");
    const slug = `off-${label}-${runId}`;
    const tenant = await prisma.tenant.create({ data: { name: slug, slug, email: `${slug}@example.test`, ownerUuid: owner.uuid } });
    const tenantUuid = tenant.uuid;
    const store = async (name: string) => {
        const { uuid } = await prisma.store.create({ data: { tenantUuid, name, slug: `${slug}-${name}`, city: "Mogadishu", timezone: "Africa/Mogadishu" } });
        const category = await prisma.category.create({ data: { tenantUuid, storeUuid: uuid, name: "Main", slug: `main-${seq++}` } });
        return { uuid, categoryUuid: category.uuid };
    };
    const product = async (at: { uuid: string; categoryUuid: string }, name: string, extra: Partial<Prisma.ProductUncheckedCreateInput> = {}, stock?: number) => {
        const { uuid } = await prisma.product.create({
            data: { tenantUuid, storeUuid: at.uuid, categoryUuid: at.categoryUuid, name, basePrice: 500, trackInventory: stock !== undefined, ...extra },
        });
        if (stock !== undefined) {
            await prisma.inventoryItem.create({ data: { tenantUuid, storeUuid: at.uuid, productUuid: uuid, currentStock: stock, availableStock: stock, quantity: stock } });
        }
        return uuid;
    };
    const person = async (name: string, storeUuids: string[], role: StoreRole = "CASHIER"): Promise<Person> => {
        const user = await newUser(name);
        const member = await prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, role: "STAFF", slug: `${slug}-${seq++}` } });
        for (const storeUuid of storeUuids) {
            await prisma.userStore.create({
                data: { userUuid: user.uuid, tenantUserUuid: member.uuid, tenantUuid, storeUuid, role, canOpenDrawer: true, canCloseDrawer: true },
            });
        }
        const token = signAccessToken({ userUuid: user.uuid, role: "CUSTOMER", tenantUuid, tokenVersion: user.tokenVersion });
        return { userUuid: user.uuid, tenantUserUuid: member.uuid, token };
    };
    return { uuid: tenantUuid, store, product, person };
}

async function tillAt(storeUuid: string, manager: Person) {
    const res = await call("POST", "/pos/terminals", manager.token, { storeUuid, name: "Till" }, { "x-device-id": `tab-${seq++}-${runId}` });
    if (res.status !== 201) throw new Error(`Register answered ${answer(res)}`);
    const uuid: string = res.body.data.terminal.uuid;
    const headers = { "x-terminal-uuid": uuid, "x-terminal-secret": res.body.data.terminalSecret };
    return {
        uuid,
        unlock: async (who: Person): Promise<string> => {
            const opened = await call("POST", "/pos/unlock", undefined, { userUuid: who.userUuid, pin: "1234" }, headers);
            if (opened.status !== 200) throw new Error(`Unlock answered ${answer(opened)}`);
            return opened.body.data.accessToken;
        },
    };
}

async function run() {
    const a = await business("a");
    const b = await business("b");
    const [s1, s2, other] = [await a.store("one"), await a.store("two"), await b.store("one")];
    const manager = await a.person("Mona", [s1.uuid, s2.uuid], "MANAGER");
    const cashier = await a.person("Amina", [s1.uuid, s2.uuid]);
    const colleague = await a.person("Bilan", [s1.uuid]);
    const elsewhere = await a.person("Faraway", [s2.uuid]);
    const left = await a.person("Left", [s1.uuid]);
    await prisma.userStore.updateMany({ where: { userUuid: left.userUuid }, data: { isActive: false } });
    const stranger = await b.person("Stranger", [other.uuid]);

    // Served in the other half of the store's day, so never now
    const hour = Number(new Intl.DateTimeFormat("en-US", { timeZone: "Africa/Mogadishu", hour: "2-digit", hourCycle: "h23" }).format(new Date()));
    const timeSlots = [hour < 12 ? { start: "18:00", end: "19:00" } : { start: "06:00", end: "07:00" }];
    const latte = await a.product(s1, "Latte");
    const lunch = await a.product(s1, "Lunch", { timeSlots });
    const soldOut = await a.product(s1, "Sold out", {}, 0);
    const scarce = await a.product(s1, "Scarce", {}, 2);
    const disabled = await a.product(s1, "Disabled", { isActive: false });
    const deleted = await a.product(s1, "Deleted", { isDeleted: true });
    const foreign = await a.product(s2, "Other store's");
    const group = await prisma.optionGroup.create({
        data: {
            tenantUuid: a.uuid, storeUuid: s1.uuid, name: "Milk", isRequired: true, minSelections: 1, maxSelections: 1,
            options: { create: { name: "Oat", extraCost: 50, isActive: false } },
        },
        include: { options: true },
    });
    const withMilk = await a.product(s1, "Flat white");
    await prisma.productOptionGroup.create({ data: { tenantUuid: a.uuid, productUuid: withMilk, optionGroupUuid: group.uuid, name: "Milk" } });
    const oat = group.options[0].uuid;

    const till = await tillAt(s1.uuid, manager);
    const pos = await till.unlock(cashier);

    console.log("\n1. Catalog");
    const catalog = (token?: string, storeUuid = s1.uuid, headers = {}) => call("GET", `/pos/catalog?storeUuid=${storeUuid}`, token, undefined, headers);
    check("no token", answer(await catalog()), "401 AUTH_REQUIRED");
    check("normal sign-in", answer(await catalog(cashier.token)), "403 POS_SCOPE_REQUIRED");
    check("their other store", answer(await catalog(pos, s2.uuid)), "404 STORE_NOT_FOUND");
    check("another tenant's store", answer(await catalog(pos, other.uuid)), "404 STORE_NOT_FOUND");
    check("no storeUuid", answer(await call("GET", "/pos/catalog", pos)), "400 VALIDATION_ERROR");
    const first = await catalog(pos);
    check("at the till", answer(first), "200 ok");
    const inCatalog = (r: Reply, uuid: string) => r.body.data.categories.flatMap((c: any) => c.products).find((p: any) => p.uuid === uuid);
    const lunchRow = inCatalog(first, lunch);
    check("item outside its hours is there", `${lunchRow?.name} ${lunchRow?.isAvailable}`, "Lunch true");
    check("  with its raw schedule", lunchRow?.timeSlots.map((t: any) => `${t.start}-${t.end}`).join(), `${timeSlots[0].start}-${timeSlots[0].end}`);
    const publicMenu = await MenuService.getStoreMenu({ tenantUuid: a.uuid, storeUuid: s1.uuid });
    const publicProducts = publicMenu.categories.flatMap((c: any) => c.products);
    check("  not on the public menu", publicProducts.some((p: any) => p.uuid === lunch), false);
    check("  whose fields are unchanged", [...publicProducts, ...publicMenu.categories].some((x: any) => "timeSlots" in x || "availableDays" in x), false);
    check("store block", Object.keys(first.body.data.store).sort().join(), "currency,hourExceptions,hours,serviceChargeRate,taxRate,timezone");
    const again = await catalog(pos, s1.uuid, { "If-None-Match": first.etag! });
    check("unchanged", `${again.status} ${again.body}`, "304 null");
    check("  also as a weak tag", (await catalog(pos, s1.uuid, { "If-None-Match": `W/${first.etag}` })).status, 304);
    await prisma.storeHourException.createMany({
        data: [3, 20].map((days) => ({
            tenantUuid: a.uuid, storeUuid: s1.uuid, exceptionDate: new Date(`${ago(-days * 1440).toISOString().slice(0, 10)}T00:00:00Z`),
            exceptionType: "HOLIDAY" as const, name: `In ${days}`, isClosed: true, createdBy: manager.userUuid, requestedBy: manager.userUuid,
        })),
    });
    const holiday = await catalog(pos, s1.uuid, { "If-None-Match": first.etag! });
    check("a holiday added: new catalog", `${holiday.status} ${holiday.body?.data.store.hourExceptions.map((e: any) => e.name)}`, "200 In 3");
    await prisma.product.update({ where: { uuid: latte }, data: { isAvailable: false } });
    await bumpCacheVersion(`menu:${s1.uuid}`);
    const switched = await catalog(pos, s1.uuid, { "If-None-Match": holiday.etag! });
    check("switched off by hand: new catalog says so", `${switched.status} ${inCatalog(switched, latte)?.isAvailable}`, "200 false");
    await prisma.product.update({ where: { uuid: latte }, data: { isAvailable: true } });
    await bumpCacheVersion(`menu:${s1.uuid}`);

    console.log("\n2. Syncing orders");
    const sale = (by = cashier, extra = {}) => ({
        cashierUserUuid: by.userUuid, soldAt: ago(30).toISOString(), collectedAmount: 500, amountTendered: 500, changeGiven: 0, handedOver: true, ...extra,
    });
    const entry = (productUuid: string, offlineSale?: unknown, extra = {}) => ({
        clientOrderUuid: crypto.randomUUID(), storeUuid: s1.uuid, orderType: "TAKEAWAY", items: [{ productUuid, quantity: 1 }],
        createdAt: ago(30).toISOString(), lastModifiedAt: ago(30).toISOString(), offlineSale, ...extra,
    });
    const sync = async (token: string, ...orders: unknown[]) => {
        const res = await call("POST", "/staff/offline/sync-orders", token, { orders }, { "x-device-id": "tab" });
        if (res.status !== 200) throw new Error(`sync-orders answered ${answer(res)}`);
        const rows: any[] = res.body.data?.results ?? res.body.results;
        return rows;
    };
    const said = (r: any) => `${r.status}${r.error ? ` ${r.error}` : ""}`;
    const one = async (token: string, order: unknown) => said((await sync(token, order))[0]);

    for (const [name, uuid, error] of [["sold out", soldOut, "OUT_OF_STOCK"], ["disabled", disabled, "PRODUCT_NOT_FOUND"], ["deleted", deleted, "PRODUCT_NOT_FOUND"], ["outside its hours", lunch, "PRODUCT_NOT_FOUND"]] as const) {
        check(`${name}, ordinary order`, await one(pos, entry(uuid)), `REJECTED ${error}`);
        check(`${name}, offline sale`, await one(pos, entry(uuid, sale())), "CREATED");
    }
    check("another store's product", await one(pos, entry(foreign, sale())), "REJECTED PRODUCT_NOT_FOUND");
    check("required option missing", await one(pos, entry(withMilk, sale())), "REJECTED INVALID_MODIFIERS");
    const oatSale = (await sync(pos, entry(withMilk, sale(), { items: [{ productUuid: withMilk, quantity: 1, modifiers: [{ optionUuid: oat }] }] })))[0];
    check("option switched off since", `${said(oatSale)} ${oatSale.totalAmount}`, "CREATED 550");
    check("nothing that adds up", await one(pos, entry(latte, sale(cashier, { changeGiven: 100 }))), "REJECTED INVALID_OFFLINE_SALE");
    check("fraction of a cent", await one(pos, entry(latte, sale(cashier, { collectedAmount: 499.5, amountTendered: 499.5 }))), "REJECTED INVALID_OFFLINE_SALE");
    check("73 hours ago", await one(pos, entry(latte, sale(cashier, { soldAt: ago(73 * 60).toISOString() }))), "REJECTED OFFLINE_SALE_TIME_INVALID");
    check("71 hours ago", await one(pos, entry(latte, sale(cashier, { soldAt: ago(71 * 60).toISOString() }))), "CREATED");
    check("in ten minutes", await one(pos, entry(latte, sale(cashier, { soldAt: ago(-10).toISOString() }))), "REJECTED OFFLINE_SALE_TIME_INVALID");
    check("normal sign-in, offline sale", await one(cashier.token, entry(latte, sale())), "REJECTED OFFLINE_SALE_NOT_ALLOWED");
    check("  ordinary order", await one(cashier.token, entry(latte)), "CREATED");
    check("POS token, their other store", await one(pos, entry(foreign, undefined, { storeUuid: s2.uuid })), "REJECTED STORE_ACCESS_DENIED");

    console.log("\n3. Who made the sale");
    const mine = entry(latte, sale(cashier));
    const theirs = entry(latte, sale(colleague));
    const mixed = await sync(pos, mine, null, { clientOrderUuid: "nope" }, theirs);
    check("bad entries don't stop the batch", mixed.map(said).join(", "), "CREATED, REJECTED INVALID_CLIENT_ORDER_UUID, REJECTED INVALID_CLIENT_ORDER_UUID, CREATED");
    const rowOf = (uuid: string) => prisma.order.findUniqueOrThrow({ where: { uuid } });
    const [mineRow, theirRow] = [await rowOf(mine.clientOrderUuid), await rowOf(theirs.clientOrderUuid)];
    check("two cashiers, each their own", `${mineRow.takenBy === cashier.userUuid} ${theirRow.takenBy === colleague.userUuid}`, "true true");
    const kept = (theirRow.pricingSnapshot as any).offlineSale;
    check("  and who synced it", kept.syncedBy, cashier.userUuid);
    check("  what was collected", `${kept.collectedAmount} ${kept.variance}`, "500 0");
    check("  marked as the client's", `${theirRow.syncSource} ${theirRow.clientOrderUuid === theirRow.uuid} ${theirRow.deviceId} ${!!theirRow.lastSyncedAt}`, "CLIENT true tab true");
    for (const [who, person] of [["another store's", elsewhere], ["former", left], ["another tenant's", stranger]] as const) {
        check(`${who} cashier`, await one(pos, entry(latte, sale(person))), "REJECTED ACTOR_NOT_ALLOWED");
    }
    const count = () => prisma.order.count({ where: { tenantUuid: a.uuid } });
    const before = await count();
    check("the same batch again", (await sync(pos, mine, theirs)).map(said).join(), "REPLAYED,REPLAYED");
    check("  creates nothing", (await count()) - before, 0);

    console.log("\n4. Stock");
    const stockOf = (productUuid: string) => prisma.inventoryItem.findUniqueOrThrow({ where: { productUuid } });
    const alertsFor = (orderUuid: string) => prisma.adminAlert.findMany({ where: { tenantUuid: a.uuid, affectedEntityId: orderUuid } });
    const three = entry(scarce, sale(cashier, { collectedAmount: 1500, amountTendered: 1500 }), { items: [{ productUuid: scarce, quantity: 3 }] });
    check("three sold, two on record", await one(pos, three), "CREATED");
    const reserved = await stockOf(scarce);
    check("  both reserved", `${reserved.availableStock} ${reserved.reservedStock}`, "0 2");
    const notes = await prisma.inventoryMovement.findMany({ where: { referenceUuid: three.clientOrderUuid, notes: { not: null } } });
    check("  the third is noted", `${notes.length} ${notes[0]?.notes}`, "1 1 sold beyond the 2 on record; count this item");
    const shortAlerts = await alertsFor(three.clientOrderUuid);
    check("  one alert", shortAlerts.map((x) => `${x.alertType} ${x.category} ${x.message}`).join(), "INVENTORY_LOW OPERATIONAL Scarce: 1 short");

    console.log("\n5. The cash");
    const opened = await call("POST", "/staff/cash-drawer/open", pos, { storeUuid: s1.uuid, startingCash: 1000, terminalId: till.uuid });
    const drawerUuid: string = opened.body.drawer.uuid;
    const process = (token: string, orderUuid: string, amount: unknown, extra = {}, key: string = crypto.randomUUID()) => call("POST", "/cashier/process", token,
        { orderUuid, paymentMethod: "CASH", amount, terminalId: till.uuid, ...extra }, { "idempotency-key": key });
    const capture = ({ handedOver: _handedOver, ...cash }: ReturnType<typeof sale>) => ({ offlineCapture: cash });
    const paidThree = await process(pos, three.clientOrderUuid, 1500, capture(three.offlineSale as any));
    check("short order is paid", answer(paidThree), "201 ok");
    check("  and its stock taken", await until(async () => (await rowOf(three.clientOrderUuid)).inventoryCommitted), true);
    const taken = await stockOf(scarce);
    check("  down to nothing, not below", `${taken.currentStock} ${taken.availableStock} ${taken.reservedStock}`, "0 0 0");
    check("  still one alert", (await alertsFor(three.clientOrderUuid)).length, 1);

    await prisma.product.update({ where: { uuid: latte }, data: { basePrice: 550 } });
    await bumpCacheVersion(`menu:${s1.uuid}`);
    const raised = entry(latte, sale(colleague), { totalAmount: 500 });
    const [created] = await sync(pos, raised);
    check("price went up while offline", `${said(created)} ${created.totalAmount} ${created.priceAdjusted}`, "CREATED 550 true");
    const cash = capture(sale(colleague));
    check("paid at the old price", answer(await process(pos, raised.clientOrderUuid, 500, cash)), "400 AMOUNT_MISMATCH");
    check("no amount", answer(await process(pos, raised.clientOrderUuid, undefined, cash)), "400 VALIDATION_ERROR");
    check("normal sign-in", answer(await process(cashier.token, raised.clientOrderUuid, 550, cash)), "403 OFFLINE_CAPTURE_NOT_ALLOWED");
    check("no token", (await call("POST", "/cashier/process", undefined, {})).status, 401);
    check("another tenant's cashier", (await process(stranger.token, raised.clientOrderUuid, 550, cash)).status, 404);
    check("outsider's name", answer(await process(pos, raised.clientOrderUuid, 550, capture(sale(elsewhere)))), "403 ACTOR_NOT_ALLOWED");
    check("card", answer(await process(pos, raised.clientOrderUuid, 550, { ...cash, paymentMethod: "CARD_TERMINAL" })), "400 VALIDATION_ERROR");
    check("not adding up", answer(await process(pos, raised.clientOrderUuid, 550, capture(sale(colleague, { changeGiven: 1 })))), "400 VALIDATION_ERROR");
    const key = crypto.randomUUID();
    const both = await Promise.all([1, 2].map(() => process(pos, raised.clientOrderUuid, 550, cash, key)));
    check("sent twice at once", both.map(answer).join(), "201 ok,201 ok");
    check("  one payment", `${both[0].body.data?.uuid === both[1].body.data?.uuid} ${await prisma.payment.count({ where: { orderUuid: raised.clientOrderUuid } })}`, "true 1");
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderUuid: raised.clientOrderUuid } });
    const evidence = (payment.snapshot as any).offlineCapture;
    check("  at the server's price", payment.amount, 550);
    check("  what was collected is kept", `${evidence.collectedAmount} ${evidence.variance}`, "500 -50");
    check("  by whoever sold it", `${payment.processedBy === colleague.userUuid} ${evidence.syncedBy === cashier.userUuid}`, "true true");
    check("  the difference is audited", await prisma.auditLog.count({ where: { entityUuid: payment.uuid, action: "OFFLINE_SALE_VARIANCE" } }), 1);
    check("same key, later", (await process(pos, raised.clientOrderUuid, 550, cash, key)).body.data?.uuid, payment.uuid);
    check("same key, other payment", answer(await process(pos, mine.clientOrderUuid, 500, capture(sale()), key)), "409 IDEMPOTENCY_KEY_MISMATCH");

    const online = await call("POST", "/order", pos, { storeUuid: s1.uuid, orderType: "TAKEAWAY", items: [{ productUuid: withMilk, quantity: 1 }] }, { "idempotency-key": crypto.randomUUID() });
    check("an online order still needs its options", online.status, 400);
    const plain = entry(latte);
    await sync(pos, plain);
    check("ordinary order, offline cash", answer(await process(pos, plain.clientOrderUuid, 550, cash)), "403 OFFLINE_CAPTURE_NOT_ALLOWED");
    check("  a cent out", answer(await process(pos, plain.clientOrderUuid, 549, { amountTendered: 1000, changeGiven: 450 })), "400 AMOUNT_MISMATCH");
    check("  wrong change", (await process(pos, plain.clientOrderUuid, 550, { amountTendered: 1000, changeGiven: 400 })).status !== 201, true);
    check("  paid as always", answer(await process(pos, plain.clientOrderUuid, 550, { amountTendered: 1000, changeGiven: 450 })), "201 ok");

    // 1000 float + 1500 + 550 + 550 expected; 1500 + 500 + 550 went in
    const closed = await call("POST", `/staff/cash-drawer/${drawerUuid}/close`, pos, { actualCash: 3550 });
    const drawer = await prisma.cashDrawer.findUniqueOrThrow({ where: { uuid: drawerUuid } });
    check("drawer closes 50 short", `${closed.status} ${drawer.expectedCash} ${drawer.variance}`, "200 3600 -50");

    console.log("\n6. Handed over: PREPARING, READY, COMPLETED");
    const advance = (status: string) => call("PATCH", `/order/${raised.clientOrderUuid}/status`, pos, { status });
    check("not straight to the end", (await advance("COMPLETED")).status !== 200, true);
    for (const status of ["PREPARING", "READY", "COMPLETED"]) check(status, answer(await advance(status)), "200 ok");
    check("  unpaid ones can't start", (await call("PATCH", `/order/${theirs.clientOrderUuid}/status`, pos, { status: "PREPARING" })).status !== 200, true);

    console.log("\n7. Never auto-cancelled");
    const [stale, expired] = [entry(latte), entry(latte)];
    await sync(pos, stale);
    const age = (orderUuid: string, minutes: number) => prisma.order.update({ where: { uuid: orderUuid }, data: { createdAt: ago(minutes) } });
    await age(mine.clientOrderUuid, 120);
    await age(stale.clientOrderUuid, 120);
    onlyTenant = a.uuid;
    await AutoCancelOrdersJob.run();
    check("two-hour-old ordinary order", (await rowOf(stale.clientOrderUuid)).status, "CANCELLED");
    check("two-hour-old offline sale", (await rowOf(mine.clientOrderUuid)).status, "PENDING");
    await sync(pos, expired);
    await age(expired.clientOrderUuid, 120);
    await OrderCancellationService.cancelExpiredOrders();
    check("the expiry job: ordinary order", (await rowOf(expired.clientOrderUuid)).status, "CANCELLED");
    check("  offline sale", (await rowOf(mine.clientOrderUuid)).status, "PENDING");
    await AutoCancelOrdersJob.run();
    const unpaid = await alertsFor(mine.clientOrderUuid);
    check("  one alert, however often it runs", unpaid.map((x) => `${x.alertType} ${x.title}`).join(), "ORDER_ISSUE Offline sale without a payment");
    onlyTenant = undefined;
    check("  none for a fresh one", (await alertsFor(theirs.clientOrderUuid)).length, 0);

    console.log("\n8. Reservation lapsed before the payment");
    const restock = (productUuid: string, n: number) => prisma.inventoryItem.update({ where: { productUuid }, data: { currentStock: n, availableStock: n, quantity: n, reservedStock: 0, reservedQuantity: 0 } });
    await restock(scarce, 2);
    const lapsed = entry(scarce, sale(), { items: [{ productUuid: scarce, quantity: 2 }] });
    await sync(pos, lapsed);
    await InventoryOrderService.releaseForOrder({ orderUuid: lapsed.clientOrderUuid }); // what ReservationExpiryJob does
    await restock(scarce, 1); // one more was sold meanwhile
    const committed = await InventoryOrderService.commitForOrder({ orderUuid: lapsed.clientOrderUuid });
    check("commit takes what is left", `${committed.retaken} ${(await stockOf(scarce)).currentStock}`, "1 0");
    check("  and raises the shortfall", (await alertsFor(lapsed.clientOrderUuid)).map((x) => x.message).join(), "Scarce: 1 short");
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
