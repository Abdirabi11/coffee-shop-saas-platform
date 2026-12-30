// LOCAL ONBOARDING CHECKS
// A brand-new owner goes from sign-up to a paid cash order using only the HTTP
// API, then the rights that make it possible are checked from the other side:
// who may not do it. Mounts the real routers in a throwaway Express app. Only
// the plan is written to the database directly (a platform admin's job).
// Every run creates its own users and tenants (left behind, tagged with the
// run id).
//
//   npx tsx scripts/test-onboarding.ts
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
const { default: cookieParser } = await import("cookie-parser");
const { default: prisma } = await import("../src/config/prisma.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { SMSService } = await import("../src/services/notification/Sms.service.ts");
const { EmailService } = await import("../src/services/notification/Email.service.ts");
const { default: authRoutes } = await import("../src/routes/auth/auth.routes.ts");
const { default: tenantRoutes } = await import("../src/routes/tenant/tenant.routes.ts");
const { default: invitationRoutes } = await import("../src/routes/tenant/invitation.routes.ts");
const { default: subscriptionRoutes } = await import("../src/routes/billing/subscription.routes.ts");
const { default: planRoutes } = await import("../src/routes/billing/plan.routes.ts");
const { default: storeRoutes } = await import("../src/routes/store/store.routes.ts");
const { default: menuRoutes } = await import("../src/routes/menu/menu.routes.ts");
const { default: menuAdminRoutes } = await import("../src/routes/menu/menuAdmin.routes.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");
const { default: orderRoutes } = await import("../src/routes/order/order.routes.ts");
const { default: cashierRoutes } = await import("../src/routes/payment/CashierPayment.routes.ts");

// Codes and links reach people by SMS and email; catch them there
const smsCodes = new Map<string, string>();
(SMSService as any).send = async ({ to, message }: { to: string; message: string }) => {
    smsCodes.set(to, message.match(/\d{4,8}/)![0]);
    return { success: true };
};
const inviteTokens = new Map<string, string>();
(EmailService as any).send = async ({ to, data }: { to: string; data?: { inviteLink?: string } }) => {
    const token = data?.inviteLink?.match(/token=([0-9a-f]{64})/)?.[1];
    if (token) inviteTokens.set(to, token);
    return { success: true };
};

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const newPhone = () => `+1777${crypto.randomInt(10_000_000, 99_999_999)}`;
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;

type Session = { token: string; tenantUuid?: string };
type Reply = { status: number; body: any };
let base = "";
async function call(method: string, path: string, who?: Session, body?: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`${base}/api${path}`, {
        method,
        headers: {
            "x-forwarded-for": randomIp(),
            "x-client-type": "native",
            ...(who && { authorization: `Bearer ${who.token}` }),
            ...(who?.tenantUuid && { "x-tenant-uuid": who.tenantUuid }),
            ...(body !== undefined && { "content-type": "application/json" }),
            ...headers,
        },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code ?? ""}`.trim();

// A step the rest depends on: checked, and fatal when it fails
function must(label: string, res: Reply, status: number) {
    check(label, res.status, status);
    if (res.status !== status) throw new Error(`"${label}" answered ${res.status}: ${JSON.stringify(res.body)}`);
    return res.body;
}

async function signUp(name: string): Promise<Session> {
    const phoneNumber = newPhone();
    must(`${name} asks for a sign-up code`, await call("POST", "/auth/signup/request-otp", undefined, { phoneNumber }), 200);
    const body = must(`${name} signs up`, await call("POST", "/auth/signup/verify", undefined, {
        phoneNumber, code: smsCodes.get(phoneNumber), firstName: name, lastName: "Onboarding",
        email: `${name.toLowerCase()}-${runId}@onboarding.test`,
    }), 201);
    return { token: body.accessToken };
}

async function openBusiness(owner: Session, label: string, planUuid: string) {
    const created = must(`${label}: business created`, await call("POST", "/tenant", owner, { name: `${label} ${runId}` }), 201);
    owner.tenantUuid = created.data.tenantUuid;
    must(`${label}: subscribed`, await call("POST", "/subscriptions", owner, { planUuid, interval: "MONTHLY" }), 201);
}

// Invited by email, creates the account, then signs in by SMS code
async function join(owner: Session, name: string, invite: Record<string, unknown>) {
    const email = `${name.toLowerCase()}-${runId}@onboarding.test`;
    const invited = must(`${name} invited`, await call("POST", "/tenant/staff/invite", owner, { email, ...invite }), 201);
    const phoneNumber = newPhone();
    const accepted = must(`${name} accepts`, await call("POST", "/invitations/accept", undefined, {
        token: inviteTokens.get(email), firstName: name, lastName: "Onboarding", phoneNumber, password: "Brew-Strong-42",
    }), 201);
    const { attemptUuid } = must(`${name} asks for a login code`, await call("POST", "/auth/login/request-otp", undefined, { phoneNumber }), 200);
    const login = must(`${name} signs in`, await call("POST", "/auth/login/verify", undefined, { attemptUuid, code: smsCodes.get(phoneNumber) }), 200);
    const session: Session = { token: login.accessToken, tenantUuid: owner.tenantUuid };
    return { session, userUuid: accepted.data.user.uuid as string, invited };
}

async function main() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }

    // One staff seat: the owner must not use it up
    const plan = await prisma.plan.create({
        data: {
            name: `Onboarding ${runId}`, slug: `onboarding-${runId}`,
            versions: { create: { version: 1, priceMonthly: 0, features: {} } },
            prices: { create: { interval: "MONTHLY", amount: 0 } },
            quotas: { create: [["maxStores", 3], ["maxStaff", 1], ["maxProducts", 10]].map(([key, limit]) => ({ quotaKey: key as string, quotaName: key as string, limit: limit as number })) },
        },
    });

    const app = express();
    app.set("trust proxy", 1);
    app.use(errorEnvelope);
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", authRoutes);
    app.use("/api/store", storeRoutes);
    app.use("/api/tenant", tenantRoutes);
    app.use("/api/invitations", invitationRoutes);
    app.use("/api/menu", menuRoutes);
    app.use("/api/admin/menu", menuAdminRoutes);
    app.use("/api/staff", staffRoutes);
    app.use("/api/order", orderRoutes);
    app.use("/api/cashier", cashierRoutes);
    app.use("/api/plans", planRoutes);
    app.use("/api/subscriptions", subscriptionRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
        console.log(`Run ${runId}\n\nFrom sign-up to an open store`);
        const owner = await signUp("Owner");
        const offered = must("plans are public", await call("GET", "/plans"), 200);
        check("  ...with the one to choose", JSON.stringify(offered).includes(plan.uuid), true);
        await openBusiness(owner, "Alpha", plan.uuid);

        const storeUuid: string = must("store created", await call("POST", "/store", owner, { name: "Alpha One", city: "Mogadishu", timezone: "Africa/Mogadishu" }), 201).data.uuid;
        const ownerAt = await prisma.userStore.findFirstOrThrow({ where: { storeUuid }, include: { tenantUser: true } });
        check("  ...the owner is its ADMIN, primary store", `${ownerAt.role} ${ownerAt.isPrimary} ${ownerAt.tenantUser?.role}`, "ADMIN true TENANT_ADMIN");
        check("  ...with every flag", [ownerAt.canAccessPOS, ownerAt.canOpenDrawer, ownerAt.canCloseDrawer, ownerAt.canManageStaff].join(), "true,true,true,true");

        const days = ["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"];
        must("hours set", await call("PUT", `/store/${storeUuid}/hours/bulk`, owner, {
            schedule: days.map((dayOfWeek) => ({ dayOfWeek, openTime: "00:00", closeTime: "23:59", is24Hours: true })),
        }), 200);

        console.log("\nTax and service charge");
        const pricing = (body: unknown, who: Session | undefined = owner) => call("PATCH", `/store/${storeUuid}/pricing`, who, body);
        const set = must("rates set", await pricing({ taxRate: 5, serviceChargeRate: 0 }), 200);
        check("  ...answered as numbers", JSON.stringify([set.data.taxRate, set.data.serviceChargeRate]), "[5,0]");
        const read = must("store read", await call("GET", `/store/${storeUuid}`, owner), 200);
        check("  ...as numbers there too", JSON.stringify([read.data.taxRate, read.data.serviceChargeRate]), "[5,0]");
        const audit = await prisma.auditLog.findMany({ where: { storeUuid, action: "STORE_PRICING_UPDATED" } });
        check("  ...audited once, before and after", `${audit.length} ${(audit[0]?.changesBefore as any)?.taxRate} -> ${(audit[0]?.changesAfter as any)?.taxRate}`, "1 0 -> 5");
        for (const [label, body] of [
            ["101%", { taxRate: 101 }], ["negative", { taxRate: -1 }], ["three decimals", { taxRate: 5.125 }],
            ["a string", { taxRate: "5" }], ["nothing", {}],
        ] as const) {
            check(`rate refused: ${label}`, outcome(await pricing(body)), "400 VALIDATION_ERROR");
        }
        const partial = must("two decimals, one field", await pricing({ taxRate: 8.29 }), 200);
        check("  ...the other rate is kept", JSON.stringify([partial.data.taxRate, partial.data.serviceChargeRate]), "[8.29,0]");
        must("back to 5%", await pricing({ taxRate: 5 }), 200);

        console.log("\nMenu");
        const categoryUuid = must("category", await call("POST", "/admin/menu/categories", owner, { storeUuid, name: "Coffee" }), 201).category.uuid;
        const groupUuid = must("option group", await call("POST", "/admin/menu/option-groups", owner, { storeUuid, name: "Size", isRequired: true, minSelections: 1, maxSelections: 1 }), 201).optionGroup.uuid;
        const option = async (name: string, extraCost: number) =>
            must(`option ${name}`, await call("POST", `/admin/menu/option-groups/${groupUuid}/options`, owner, { name, extraCost }), 201).option.uuid;
        await option("Small", 0);
        const largeUuid = await option("Large", 50);
        const productUuid: string = must("product", await call("POST", "/admin/menu/products", owner, { storeUuid, categoryUuid, name: "Shaah", basePrice: 350 }), 201).product.uuid;
        must("options linked to it", await call("POST", `/admin/menu/products/${productUuid}/option-groups/${groupUuid}`, owner, {}), 201);
        const menu = must("public menu", await call("GET", `/menu/${storeUuid}`, undefined, undefined, { "x-tenant-uuid": owner.tenantUuid! }), 200);
        check("  ...shows the product and its option", JSON.stringify(menu).includes(productUuid) && JSON.stringify(menu).includes(largeUuid), true);

        console.log("\nStaff");
        const invite = (body: Record<string, unknown>) => call("POST", "/tenant/staff/invite", owner, { email: `nobody-${runId}@onboarding.test`, role: "STAFF", ...body });
        check("unknown store role", outcome(await invite({ storeUuids: [storeUuid], storeRole: "BOSS" })), "400 VALIDATION_ERROR");
        check("store role without a store", outcome(await invite({ storeRole: "CASHIER" })), "400 VALIDATION_ERROR");
        const cashier = await join(owner, "Cashier", { role: "STAFF", storeUuids: [storeUuid], storeRole: "CASHIER" });
        check("  ...the reply has no invitation token", "token" in cashier.invited.data, false);
        const cashierAt = await prisma.userStore.findFirstOrThrow({ where: { storeUuid, userUuid: cashier.userUuid } });
        check("  ...a CASHIER who can run a drawer", `${cashierAt.role} ${cashierAt.canOpenDrawer} ${cashierAt.canCloseDrawer}`, "CASHIER true true");
        check("the plan's one seat is now taken", outcome(await invite({ storeUuids: [storeUuid] })), "409 PLAN_LIMIT_REACHED");

        console.log("\nDrawer rights");
        const terminalId = `T-${runId}`;
        const openDrawer = (who: Session) => call("POST", "/staff/cash-drawer/open", who, { storeUuid, startingCash: 5000, terminalId });
        const setFlags = (who: Session | undefined, body: Record<string, unknown>, target = cashier.userUuid) =>
            call("PATCH", `/staff/${target}`, who, { storeUuid, ...body });
        const off = must("owner takes the cashier's away", await setFlags(owner, { canOpenDrawer: false }), 200);
        check("  ...only that one", `${off.storeAccess?.canOpenDrawer} ${off.storeAccess?.canCloseDrawer} ${off.storeAccess?.canAccessPOS}`, "false true true");
        check("  ...so no drawer", outcome(await openDrawer(cashier.session)), "403 NO_PERMISSION_OPEN_DRAWER");
        check("cashier gives it back to themselves", (await setFlags(cashier.session, { canOpenDrawer: true })).status, 403);
        check("no token", (await setFlags(undefined, { canOpenDrawer: true })).status, 401);
        check("not a boolean", outcome(await setFlags(owner, { canOpenDrawer: "yes" })), "400 VALIDATION_ERROR");
        must("owner gives it back", await setFlags(owner, { canOpenDrawer: true }), 200);

        console.log("\nA cash sale");
        const drawerUuid: string = must("cashier opens a drawer", await openDrawer(cashier.session), 201).drawer.uuid;
        const placed = must("order with a Large", await call("POST", "/order", cashier.session, {
            storeUuid, orderType: "TAKEAWAY", items: [{ productUuid, quantity: 2, modifiers: [{ optionUuid: largeUuid }] }],
        }, { "idempotency-key": crypto.randomUUID() }), 201);
        const orderUuid: string = placed.order.uuid;
        // 2 x (3.50 + 0.50), plus 5%
        check("  ...total includes tax", `${placed.order.totalAmount}`, "840");
        const due = placed.order.totalAmount;
        const paid = must("paid in cash", await call("POST", "/cashier/process", cashier.session, {
            orderUuid, paymentMethod: "CASH", amount: due, amountTendered: 1000, changeGiven: 1000 - due, terminalId,
        }, { "idempotency-key": crypto.randomUUID() }), 201);
        check("  ...exact change", paid.data.changeGiven, 160);
        const order = await prisma.order.findUniqueOrThrow({ where: { uuid: orderUuid }, include: { payments: true } });
        check("  ...order", `${order.status} ${order.paymentStatus} tax ${order.taxAmount}`, "PAID COMPLETED tax 40");
        check("  ...payment is in the cashier's drawer", order.payments[0]?.drawerUuid, drawerUuid);

        console.log("\nRates apply to new orders");
        const line = { storeUuid, orderType: "TAKEAWAY", items: [{ productUuid, quantity: 1, modifiers: [{ optionUuid: largeUuid }] }] };
        const place = async (label: string) =>
            must(label, await call("POST", "/order", cashier.session, line, { "idempotency-key": crypto.randomUUID() }), 201).order;
        const pending = await place("an order at 5%");
        must("tax raised to 10%", await pricing({ taxRate: 10 }), 200);
        const totalOf = async (uuid: string) => (await prisma.order.findUniqueOrThrow({ where: { uuid } })).totalAmount;
        check("  ...the pending order keeps its total", await totalOf(pending.uuid), 420);
        check("  ...so does the paid one", await totalOf(orderUuid), 840);
        check("  ...a new order pays 10%", (await place("a new order")).totalAmount, 440);
        // Editing an order prices all of it again, at the rate of that moment
        must("an item added to the pending order", await call("POST", `/order/${pending.uuid}/items`, cashier.session, line.items[0]), 200);
        check("  ...which moves all of it to 10%", await totalOf(pending.uuid), 880);

        console.log("\nWho may not");
        const product = (who: Session | undefined) => call("POST", "/admin/menu/products", who, { storeUuid, categoryUuid, name: "Sneaky", basePrice: 100 });
        check("cashier creates a product", outcome(await product(cashier.session)), "403 FORBIDDEN");
        check("cashier sets the tax rate", (await pricing({ taxRate: 0 }, cashier.session)).status, 403);
        check("no token sets the tax rate", (await call("PATCH", `/store/${storeUuid}/pricing`, undefined, { taxRate: 0 })).status, 401);

        const regional = await join(owner, "Regional", { role: "REGIONAL_MANAGER" });
        check("regional manager without an assignment creates a product", outcome(await product(regional.session)), "403 FORBIDDEN");
        const flagsByRegional = await setFlags(regional.session, { canOpenDrawer: false });
        check("  ...or changes drawer rights", flagsByRegional.status, 403);

        const rival = await signUp("Rival");
        await openBusiness(rival, "Beta", plan.uuid);
        check("another owner creates a product in this store", (await product(rival)).status, 404);
        check("  ...sets its tax rate", (await pricing({ taxRate: 0 }, rival)).status, 404);
        check("  ...reads it", (await call("GET", `/store/${storeUuid}`, rival)).status, 404);
        check("  ...changes its cashier's drawer rights", (await setFlags(rival, { canOpenDrawer: false })).status, 404);
        check("  ...invites someone to it", outcome(await call("POST", "/tenant/staff/invite", rival, {
            email: `spy-${runId}@onboarding.test`, role: "STAFF", storeUuids: [storeUuid], storeRole: "CASHIER",
        })), "404 STORE_NOT_FOUND");
        const rate = await prisma.store.findUniqueOrThrow({ where: { uuid: storeUuid } });
        check("the rate is still the owner's", rate.taxRate.toNumber(), 10);

        // Becoming ADMIN of the new store would take a second seat
        const partner = await join(owner, "Partner", { role: "TENANT_ADMIN" });
        const second = () => call("POST", "/store", partner.session, { name: "Alpha Two", city: "Mogadishu" });
        check("co-admin opens a store with no seat left", outcome(await second()), "409 PLAN_LIMIT_REACHED");
        check("  ...no store left behind", await prisma.store.count({ where: { tenantUuid: owner.tenantUuid! } }), 1);
        const ownersSecond = must("the owner can", await call("POST", "/store", owner, { name: "Alpha Two", city: "Mogadishu" }), 201);
        check("  ...not their primary store", (await prisma.userStore.findFirstOrThrow({ where: { storeUuid: ownersSecond.data.uuid } })).isPrimary, false);
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-onboarding failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
