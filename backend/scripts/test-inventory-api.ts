// LOCAL INVENTORY API AND IMAGE UPLOAD CHECKS
// Tracks a product, sells it down and corrects its stock over HTTP, checks
// who may do what, then that menu images can only come from the caller's own
// Cloudinary folder, and that the menu editor's list is complete while hidden
// products stay out of the public one. Mounts the real routers in a throwaway
// Express app.
// Nothing is sent to Cloudinary: signatures are recomputed here by its
// documented algorithm. Every run creates its own users and tenants (left
// behind, tagged with the run id).
//
//   npx tsx scripts/test-inventory-api.ts
//
// Exits non-zero if any check fails. Local databases only.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { isDeepStrictEqual } from "node:util";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();

process.env.LOG_LEVEL ??= "fatal";
// Made-up account: the real one, if set, isn't used
const CLOUD = "inventory-test";
const SECRET = "not-a-real-cloudinary-secret";
Object.assign(process.env, { CLOUDINARY_CLOUD_NAME: CLOUD, CLOUDINARY_API_KEY: "123456789012345", CLOUDINARY_API_SECRET: SECRET });
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: prisma } = await import("../src/config/prisma.ts");
const { env } = await import("../src/config/env.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { SubscriptionService } = await import("../src/services/billing/Subscription.service.ts");
const { InventoryOrderService } = await import("../src/services/inventory/InventoryOrder.service.ts");
const { default: inventoryRoutes } = await import("../src/routes/inventory/inventory.routes.ts");
const { default: menuRoutes } = await import("../src/routes/menu/menu.routes.ts");
const { default: menuAdminRoutes } = await import("../src/routes/menu/menuAdmin.routes.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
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

async function person(name: string, globalRole: "ADMIN" | "CUSTOMER" = "CUSTOMER") {
    return prisma.user.create({
        data: { phoneNumber: `+1888${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "Inventory", globalRole },
    });
}
type User = Awaited<ReturnType<typeof person>>;
const session = (user: User, tenantUuid: string): Session => ({
    token: signAccessToken({ userUuid: user.uuid, role: user.globalRole as any, tenantUuid, tokenVersion: user.tokenVersion }),
    tenantUuid,
});

async function business(label: string, planUuid: string) {
    const owner = await person(`Owner${label}`, "ADMIN");
    const tenant = await prisma.tenant.create({
        data: { name: `Inventory ${label} ${runId}`, slug: `inventory-${label.toLowerCase()}-${runId}`, email: `${label}@inventory.test`, ownerUuid: owner.uuid },
    });
    await SubscriptionService.createSubscription({ tenantUuid: tenant.uuid, planUuid, interval: "MONTHLY" });
    await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, role: "TENANT_ADMIN", slug: `owner-${label}-${runId}` } });
    return { tenantUuid: tenant.uuid, owner: session(owner, tenant.uuid) };
}

async function shop(tenantUuid: string, label: string) {
    const store = await prisma.store.create({
        data: { tenantUuid, name: `Inventory ${label} ${runId}`, slug: `inventory-${label.toLowerCase()}-${runId}`, city: "Mogadishu" },
    });
    await prisma.storeOpeningHour.createMany({
        data: (["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"] as const).map((dayOfWeek) => ({
            tenantUuid, storeUuid: store.uuid, dayOfWeek, periods: [], is24Hours: true,
        })),
    });
    return store.uuid;
}

async function staff(tenantUuid: string, storeUuid: string, role: "MANAGER" | "SHIFT_SUPERVISOR" | "CASHIER") {
    const user = await person(role);
    const membership = await prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, role: "STAFF", slug: `${role.toLowerCase()}-${user.uuid}` } });
    await prisma.userStore.create({ data: { userUuid: user.uuid, tenantUserUuid: membership.uuid, tenantUuid, storeUuid, role } });
    return session(user, tenantUuid);
}

async function main() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }

    const plan = await prisma.plan.create({
        data: {
            name: `Inventory ${runId}`, slug: `inventory-${runId}`,
            versions: { create: { version: 1, priceMonthly: 0, features: {} } },
            prices: { create: { interval: "MONTHLY", amount: 0 } },
            quotas: { create: ["maxStores", "maxStaff", "maxProducts"].map((quotaKey) => ({ quotaKey, quotaName: quotaKey, limit: 100 })) },
        },
    });
    const alpha = await business("Alpha", plan.uuid);
    const beta = await business("Beta", plan.uuid);
    const one = await shop(alpha.tenantUuid, "One");
    const two = await shop(alpha.tenantUuid, "Two");
    await shop(beta.tenantUuid, "Rival");
    const manager = await staff(alpha.tenantUuid, one, "MANAGER");
    const supervisor = await staff(alpha.tenantUuid, one, "SHIFT_SUPERVISOR");
    const cashier = await staff(alpha.tenantUuid, one, "CASHIER");

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/menu", menuRoutes);
    app.use("/api/admin/menu", menuAdminRoutes);
    app.use("/api/inventory", inventoryRoutes);
    app.use("/api/order", orderRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const newCategory = async (who: Session, storeUuid: string) =>
        must("category", await call("POST", "/admin/menu/categories", who, { storeUuid, name: "Beans" }), 201).category.uuid as string;
    const newProduct = async (who: Session, storeUuid: string, categoryUuid: string, name: string) =>
        must(`product ${name}`, await call("POST", "/admin/menu/products", who, { storeUuid, categoryUuid, name, basePrice: 350 }), 201).product.uuid as string;
    const item = (productUuid: string, storeUuid = one) => `/inventory/stores/${storeUuid}/items/${productUuid}`;
    const adjust = (who: Session | undefined, productUuid: string, body: unknown, key: string | null = crypto.randomUUID(), storeUuid = one) =>
        call("POST", `${item(productUuid, storeUuid)}/adjust`, who, body, key ? { "idempotency-key": key } : {});
    const stock = async (productUuid: string) => {
        const row = await prisma.inventoryItem.findUniqueOrThrow({ where: { productUuid } });
        return `${row.currentStock}/${row.reservedStock}/${row.availableStock}`; // current/reserved/available
    };
    const order = (productUuid: string, quantity: number) =>
        call("POST", "/order", cashier, { storeUuid: one, orderType: "TAKEAWAY", items: [{ productUuid, quantity }] }, { "idempotency-key": crypto.randomUUID() });
    const onMenu = async (productUuid: string) => {
        const { body } = await call("GET", `/menu/products/${productUuid}?storeUuid=${one}`, undefined, undefined, { "x-tenant-uuid": alpha.tenantUuid });
        const product = body?.data ?? body?.product;
        return `${product?.inStock} ${product?.currentStock}`;
    };

    try {
        console.log(`Run ${runId}\n\nStart tracking`);
        const category = await newCategory(alpha.owner, one);
        const latte = await newProduct(alpha.owner, one, category, "Latte");
        const mocha = await newProduct(alpha.owner, one, category, "Mocha");
        const productPatch = (body: unknown) => call("PATCH", `/admin/menu/products/${latte}`, alpha.owner, body);
        check("tracking on without an item", outcome(await productPatch({ trackInventory: true })), "409 INVENTORY_ITEM_REQUIRED");
        check("a new product already tracked", outcome(await call("POST", "/admin/menu/products", alpha.owner, {
            storeUuid: one, categoryUuid: category, name: "Tracked", basePrice: 1, trackInventory: true,
        })), "409 INVENTORY_ITEM_REQUIRED");
        check("adjust before there is an item", outcome(await adjust(manager, latte, { quantity: 1, type: "RESTOCK", reason: "delivery" })), "404 INVENTORY_NOT_FOUND");
        check("no opening stock", outcome(await call("PUT", item(latte), manager, { reorderPoint: 2 })), "400 OPENING_STOCK_REQUIRED");
        check("negative opening stock", outcome(await call("PUT", item(latte), manager, { openingStock: -1 })), "400 VALIDATION_ERROR");
        const created = must("item created", await call("PUT", item(latte), manager, { openingStock: 5, reorderPoint: 2 }), 201);
        check("  ...in stock", `${created.data.status} ${await stock(latte)}`, "IN_STOCK 5/0/5");
        check("  ...product is tracked", (await prisma.product.findUniqueOrThrow({ where: { uuid: latte } })).trackInventory, true);
        check("opening stock twice", outcome(await call("PUT", item(latte), manager, { openingStock: 50 })), "409 INVENTORY_ITEM_EXISTS");
        must("thresholds only", await call("PUT", item(latte), manager, { reorderPoint: 3 }), 200);
        check("  ...stock untouched", await stock(latte), "5/0/5");
        const race = await Promise.all([1, 2, 3].map(() => call("PUT", item(mocha), manager, { openingStock: 60 })));
        check("three first PUTs at once", race.map(outcome).sort().join(", "), "201, 409 INVENTORY_ITEM_EXISTS, 409 INVENTORY_ITEM_EXISTS");

        console.log("\nSell it down");
        const first = must("order for 3", await order(latte, 3), 201).order.uuid as string;
        check("  ...reserved", await stock(latte), "5/3/2");
        check("  ...the menu shows what is left", await onMenu(latte), "true 2");
        check("order for 3 more", outcome(await order(latte, 3)), "409 OUT_OF_STOCK");
        check("stop tracking while reserved", outcome(await call("DELETE", item(latte), manager)), "409 INVENTORY_RESERVED");
        check("  ...nor through the product", outcome(await productPatch({ trackInventory: false })), "409 INVENTORY_RESERVED");
        check("adjust below what is reserved", outcome(await adjust(manager, latte, { quantity: -3, type: "ADJUSTMENT", reason: "recount" })), "409 INSUFFICIENT_STOCK");
        check("  ...nothing changed", await stock(latte), "5/3/2");
        await InventoryOrderService.commitForOrder({ orderUuid: first }); // as a confirmed payment does
        check("sold", await stock(latte), "2/0/2");
        must("order for the last 2", await order(latte, 2), 201);
        check("  ...the menu says sold out", await onMenu(latte), "false 0");
        check("one more", outcome(await order(latte, 1)), "409 OUT_OF_STOCK");

        console.log("\nAdjust");
        const parallel = await Promise.all(Array.from({ length: 20 }, (_, i) =>
            adjust(manager, mocha, { quantity: i % 2 ? -(i + 1) : i + 1, type: "ADJUSTMENT", reason: `count ${i}` })));
        check("20 at once", parallel.filter((r) => r.status === 200).length, 20);
        // +1 -2 +3 -4 ... +19 -20 = -10
        check("  ...sum exactly", await stock(mocha), "50/0/50");
        const moves = await prisma.inventoryMovement.aggregate({ where: { productUuid: mocha }, _sum: { quantity: true }, _count: true });
        check("  ...and so do the movements", `${moves._count} ${moves._sum.quantity}`, "21 50");

        const key = crypto.randomUUID();
        const restock = { quantity: 10, type: "RESTOCK", reason: "delivery" };
        const original = must("restock", await adjust(manager, mocha, restock, key), 200);
        const replay = must("  ...repeated with its key", await adjust(manager, mocha, restock, key), 200);
        check("  ...same answer", isDeepStrictEqual(replay, original), true); // stored as jsonb, which reorders keys
        check("  ...added once", await stock(mocha), "60/0/60");
        check("  ...the key for something else", outcome(await adjust(manager, mocha, { ...restock, quantity: 11 }, key)), "409 IDEMPOTENCY_KEY_MISMATCH");
        check("no key", outcome(await adjust(manager, mocha, restock, null)), "400 IDEMPOTENCY_KEY_REQUIRED");
        for (const [label, body] of [
            ["zero", { ...restock, quantity: 0 }], ["a fraction", { ...restock, quantity: 1.5 }], ["short reason", { ...restock, reason: "ok" }],
            ["unknown type", { ...restock, type: "SALE" }], ["waste that adds", { ...restock, type: "WASTE" }], ["restock that removes", { ...restock, quantity: -1 }],
        ] as const) check(`refused: ${label}`, outcome(await adjust(manager, mocha, body)), "400 VALIDATION_ERROR");

        console.log("\nLists");
        const list = must("items", await call("GET", `/inventory/stores/${one}/items?limit=1`, supervisor), 200);
        check("  ...first page", `${list.data.length} ${list.data[0].product.name} ${list.nextCursor === list.data[0].uuid}`, "1 Latte true");
        const next = must("  ...second page", await call("GET", `/inventory/stores/${one}/items?limit=1&cursor=${list.nextCursor}`, supervisor), 200);
        check("  ...the rest", `${next.data[0].product.name} ${next.nextCursor}`, "Mocha null");
        const names = async (query: string) => (await call("GET", `/inventory/stores/${one}/items?${query}`, supervisor)).body.data.map((i: any) => i.product.name).join();
        // Status follows the stock on hand: 2 are still there, though reserved
        check("by status", await names("status=LOW_STOCK"), "Latte");
        check("by name", await names("search=moch"), "Mocha");
        const movements = `/inventory/stores/${one}/movements`;
        const page = must("movements", await call("GET", `${movements}?productUuid=${mocha}&limit=20`, supervisor), 200);
        const rest = must("  ...next page", await call("GET", `${movements}?productUuid=${mocha}&limit=20&cursor=${page.nextCursor}`, supervisor), 200);
        check("  ...all 22, none twice", new Set([...page.data, ...rest.data].map((m: any) => m.uuid)).size, 22);
        check("  ...before the run", (await call("GET", `${movements}?to=2020-01-01T00:00:00Z`, supervisor)).body.data.length, 0);
        check("  ...a bad date", outcome(await call("GET", `${movements}?from=yesterday`, supervisor)), "400 VALIDATION_ERROR");

        console.log("\nStop tracking");
        const kept = await prisma.inventoryMovement.count({ where: { productUuid: mocha } });
        must("stopped", await call("DELETE", item(mocha), manager), 200);
        check("  ...history kept", await prisma.inventoryMovement.count({ where: { productUuid: mocha } }), kept);
        check("  ...not in the list", await names("search=moch"), "");
        const untracked = must("more than was in stock can be ordered", await order(mocha, 61), 201).order.uuid as string;
        await InventoryOrderService.commitForOrder({ orderUuid: untracked });
        check("  ...stock is left alone", await stock(mocha), "60/0/60");
        must("tracked again through the product", await call("PATCH", `/admin/menu/products/${mocha}`, alpha.owner, { trackInventory: true }), 200);
        check("  ...and limited again", outcome(await order(mocha, 61)), "409 OUT_OF_STOCK");

        console.log("\nWho may not");
        const waste = { quantity: -1, type: "WASTE", reason: "spilled" };
        must("supervisor records waste", await adjust(supervisor, mocha, waste), 200);
        must("  ...and damage", await adjust(supervisor, mocha, { ...waste, type: "DAMAGE" }), 200);
        for (const type of ["RESTOCK", "ADJUSTMENT", "RETURN", "TRANSFER"]) {
            check(`  ...not ${type}`, outcome(await adjust(supervisor, mocha, { quantity: 1, type, reason: "sneaky" })), "403 INSUFFICIENT_ROLE");
        }
        const endpoints: Array<[string, string, (p: string, s: string) => string, unknown]> = [
            ["items", "GET", (_p, s) => `/inventory/stores/${s}/items`, undefined],
            ["movements", "GET", (_p, s) => `/inventory/stores/${s}/movements`, undefined],
            ["put", "PUT", (p, s) => item(p, s), { reorderPoint: 1 }],
            ["delete", "DELETE", (p, s) => item(p, s), undefined],
            ["adjust", "POST", (p, s) => `${item(p, s)}/adjust`, waste],
        ];
        for (const [name, method, path, body] of endpoints) {
            const as = async (who: Session | undefined, storeUuid = one) =>
                (await call(method, path(mocha, storeUuid), who, body, { "idempotency-key": crypto.randomUUID() })).status;
            check(`${name}: no token, cashier, another tenant, manager of another store`,
                [await as(undefined), await as(cashier), await as(beta.owner), await as(manager, two)].join(), "401,403,404,403");
        }
        check("supervisor starts tracking", (await call("PUT", item(latte), supervisor, { reorderPoint: 1 })).status, 403);
        check("product of another store, put", outcome(await call("PUT", item(mocha, two), alpha.owner, { openingStock: 1 })), "404 PRODUCT_NOT_FOUND");
        check("  ...adjust", outcome(await adjust(alpha.owner, mocha, waste, crypto.randomUUID(), two)), "404 PRODUCT_NOT_FOUND");
        check("  ...delete", outcome(await call("DELETE", item(mocha, two), alpha.owner)), "404 PRODUCT_NOT_FOUND");
        check("only the two losses were taken", await stock(mocha), "58/0/58");

        console.log("\nImage uploads");
        const wanted = { storeUuid: one, kind: "product", contentType: "image/webp", bytes: 120_000 };
        const sign = (who: Session | undefined, body: Record<string, unknown> = {}) => call("POST", "/admin/menu/uploads/signature", who, { ...wanted, ...body });
        const signed = must("signature", await sign(alpha.owner), 200);
        const { publicId, timestamp, signature, restrictions, cloudName } = signed.data;
        check("  ...in the caller's folder", publicId.startsWith(`t/${alpha.tenantUuid}/s/${one}/product/`), true);
        // Cloudinary's algorithm: sorted name=value pairs, then the secret, SHA-1
        const params: Record<string, unknown> = { public_id: publicId, timestamp, ...restrictions };
        const toSign = Object.keys(params).sort().map((name) => `${name}=${params[name]}`).join("&");
        check("  ...valid", signature, crypto.createHash("sha1").update(toSign + SECRET).digest("hex"));
        check("  ...restricts format and size", `${restrictions.allowed_formats} ${restrictions.transformation}`, "webp c_limit,h_1600,w_1600");
        check("  ...no secret", JSON.stringify(signed).includes(SECRET), false);
        check("a tenantUuid in the body is ignored", (await sign(alpha.owner, { tenantUuid: beta.tenantUuid })).body.data.publicId.startsWith(`t/${alpha.tenantUuid}/`), true);
        for (const [label, body] of [["a gif", { contentType: "image/gif" }], ["an svg", { contentType: "image/svg+xml" }], ["over 5 MB", { bytes: 5 * 1024 * 1024 + 1 }], ["another kind", { kind: "../x" }]] as const) {
            check(`refused: ${label}`, outcome(await sign(alpha.owner, body)), "400 VALIDATION_ERROR");
        }
        check("no token, cashier, another tenant's store", [(await sign(undefined)).status, (await sign(cashier)).status, (await sign(beta.owner)).status].join(), "401,403,404");
        env.CLOUDINARY_API_SECRET = undefined;
        check("not configured", outcome(await sign(alpha.owner)), "503 UPLOADS_NOT_CONFIGURED");
        env.CLOUDINARY_API_SECRET = SECRET;

        console.log("\nImage URLs and update bodies");
        const at = (id: string, before = "", cloud = cloudName) => `https://res.cloudinary.com/${cloud}/image/upload/${before}${id}.webp`;
        const foreign = publicId.replace(alpha.tenantUuid, beta.tenantUuid);
        const targets = [["product", `/admin/menu/products/${latte}`], ["category", `/admin/menu/categories/${category}`]] as const;
        for (const [kind, path] of targets) {
            const patch = async (body: unknown) => outcome(await call("PATCH", path, alpha.owner, body));
            check(`${kind}: own image`, await patch({ imageUrl: at(publicId, "v1700000000/") }), "200");
            for (const [label, imageUrl] of [
                ["another tenant's", at(foreign)], ["another cloud's", at(publicId, "", "someone-else")], ["another site's", "https://example.com/a.webp"],
                ["one overlaying another image", at(publicId, "l_fetch:aHR0cHM6Ly9leGFtcGxlLmNvbQ/")], ["with ..", at(`${publicId}/../../x`)],
            ]) check(`  ...not ${label}`, await patch({ imageUrl }), "400 VALIDATION_ERROR");
            for (const field of ["tenantUuid", "storeUuid", "uuid"]) {
                check(`  ...${field} in the body`, await patch({ name: "Moved", [field]: beta.tenantUuid }), "400 VALIDATION_ERROR");
            }
        }
        check("the refused updates changed nothing", (await prisma.product.findUniqueOrThrow({ where: { uuid: latte } })).imageUrl, at(publicId, "v1700000000/"));
        check("foreign image on a new product", outcome(await call("POST", "/admin/menu/products", alpha.owner, { storeUuid: one, categoryUuid: category, name: "X", basePrice: 1, imageUrl: at(foreign) })), "400 VALIDATION_ERROR");
        check("  ...on a new category", outcome(await call("POST", "/admin/menu/categories", alpha.owner, { storeUuid: one, name: "X", imageUrl: at(foreign) })), "400 VALIDATION_ERROR");
        await prisma.product.update({ where: { uuid: latte }, data: { imageUrl: "https://example.com/old.jpg" } });
        const kept2 = must("an older URL survives another edit", await productPatch({ name: "Latte 2" }), 200);
        check("  ...and is still returned", kept2.product.imageUrl, "https://example.com/old.jpg");
        must("null clears it", await productPatch({ imageUrl: null }), 200);

        console.log("\nThe menu editor's list, and what is hidden");
        const schedule = { availableDays: ["MONDAY"], timeSlots: [{ start: "11:00", end: "14:00" }], availableFrom: "2026-01-01T00:00:00.000Z", availableUntil: null };
        must("schedule", await call("PUT", `/admin/menu/products/${latte}/availability`, alpha.owner, schedule), 200);
        must("details", await productPatch({ sku: "LATTE-1", calories: 120, preparationTime: 4, isActive: false }), 200);
        const group = must("option group", await call("POST", "/admin/menu/option-groups", alpha.owner, { storeUuid: one, name: "Size" }), 201).optionGroup.uuid as string;
        must("linked", await call("POST", `/admin/menu/products/${latte}/option-groups/${group}`, alpha.owner), 201);
        const menuOf = (who: Session | undefined, storeUuid = one) => call("GET", `/admin/menu/categories/${storeUuid}`, who);
        const listed = async (productUuid: string) => must("list", await menuOf(alpha.owner), 200)
            .categories.flatMap((c: any) => c.products).find((p: any) => p.uuid === productUuid);
        const { uuid: _uuid, updatedAt, order: _order, ...shown } = await listed(latte);
        check("a hidden product, in full", isDeepStrictEqual(shown, {
            name: "Latte 2", description: null, imageUrl: null, sku: "LATTE-1", basePrice: 350, tags: [], calories: 120, preparationTime: 4,
            isActive: false, isAvailable: true, isFeatured: false, trackInventory: true, ...schedule, optionGroups: [{ optionGroupUuid: group }],
        }) && !Number.isNaN(Date.parse(updatedAt)) ? "ok" : JSON.stringify(shown), "ok");
        check("no token, another tenant's store", [(await menuOf(undefined)).status, (await menuOf(beta.owner)).status].join(), "401,404");

        must("calories and preparation time cleared", await productPatch({ calories: null, preparationTime: null }), 200);
        const cleared = await listed(latte);
        check("  ...both are null", `${cleared.calories} ${cleared.preparationTime}`, "null null");
        check("  ...a negative is still refused", outcome(await productPatch({ calories: -1 })), "400 VALIDATION_ERROR");

        check("a SKU that is taken", outcome(await call("PATCH", `/admin/menu/products/${mocha}`, alpha.owner, { sku: "LATTE-1" })), "400 DUPLICATE_PRODUCT");
        const other = must("second category", await call("POST", "/admin/menu/categories", alpha.owner, { storeUuid: one, name: "Tea" }), 201).category.uuid as string;
        check("a category name that is taken", outcome(await call("PATCH", `/admin/menu/categories/${other}`, alpha.owner, { name: "Beans" })), "400 DUPLICATE_CATEGORY");

        const inPublic = async (productUuid: string) =>
            outcome(await call("GET", `/menu/products/${productUuid}?storeUuid=${one}`, undefined, undefined, { "x-tenant-uuid": alpha.tenantUuid }));
        check("public: a hidden product", await inPublic(latte), "404 PRODUCT_NOT_FOUND");
        must("sold out", await call("PATCH", `/admin/menu/products/${mocha}`, alpha.owner, { isAvailable: false }), 200);
        check("public: one that is only sold out", await inPublic(mocha), "200");
        must("category hidden", await call("PATCH", `/admin/menu/categories/${category}`, alpha.owner, { isActive: false }), 200);
        check("public: one in a hidden category", await inPublic(mocha), "404 PRODUCT_NOT_FOUND");

    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-inventory-api failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
