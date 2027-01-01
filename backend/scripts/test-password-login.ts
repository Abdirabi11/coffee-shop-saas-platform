// LOCAL PASSWORD LOGIN, /auth/me AND SHOP SETTINGS CHECKS
// Mounts the real auth, tenant, store and staff routers in a throwaway Express
// app and calls them over HTTP. Every run creates its own users and tenants
// (left behind, tagged with the run id).
//
// Covers: anyone with a password can sign in, and failures look alike; a first
// password is set once; /auth/me gives each membership's owner flag, tenant
// status and stores, and nothing private; people on one address don't use up
// each other's attempts; invitations are revoked only by their own tenant and
// listed without their token; opening hours are validated.
//
//   npx tsx scripts/test-password-login.ts
//
// Exits non-zero if any check fails. Local databases only.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient, type StoreRole, type TenantRole } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: cookieParser } = await import("cookie-parser");
const { default: bcrypt } = await import("bcrypt");
const { default: prisma } = await import("../src/config/prisma.ts");
const { env } = await import("../src/config/env.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { AuthService } = await import("../src/services/auth/Auth.service.ts");
const { SMSService } = await import("../src/services/notification/Sms.service.ts");
const { default: authRoutes } = await import("../src/routes/auth/auth.routes.ts");
const { default: tenantRoutes } = await import("../src/routes/tenant/tenant.routes.ts");
const { default: storeRoutes } = await import("../src/routes/store/store.routes.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");

(SMSService as any).send = async () => ({ success: true });

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const PASSWORD = "Brew-Strong-42";
const passwordHash = await bcrypt.hash(PASSWORD, 12);
const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const newPhone = () => `+1888${crypto.randomInt(10_000_000, 99_999_999)}`;
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;

let base = "";
type Reply = { status: number; body: any; retryAfter: string | null };
// Each call comes from its own address unless `ip` is given
async function call(method: string, path: string, opts: { token?: string; tenant?: string; body?: unknown; ip?: string } = {}): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: {
            "x-forwarded-for": opts.ip ?? randomIp(), "x-client-type": "native",
            ...(opts.token && { authorization: `Bearer ${opts.token}` }),
            ...(opts.tenant && { "x-tenant-uuid": opts.tenant }),
            ...(opts.body !== undefined && { "content-type": "application/json" }),
        },
        ...(opts.body !== undefined && { body: JSON.stringify(opts.body) }),
    });
    return { status: res.status, body: await res.json().catch(() => null), retryAfter: res.headers.get("retry-after") };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code ?? ""}`.trim();
const login = (body: object, ip?: string) => call("POST", "/auth/login/password", { body: { password: PASSWORD, ...body }, ip });

const user = (name: string, data: object = {}) => prisma.user.create({
    data: {
        phoneNumber: newPhone(), firstName: name, lastName: "LOGIN", globalRole: "CUSTOMER", isVerified: true,
        email: `${name.toLowerCase()}-${runId}@login.test`, passwordHash, ...data,
    },
});
async function tenantFor(owner: { uuid: string }, name: string) {
    const slug = `${name.toLowerCase()}-${runId}`;
    const tenant = await prisma.tenant.create({ data: { name, slug, email: `${slug}@login.test`, ownerUuid: owner.uuid } });
    await join(tenant, owner, "TENANT_ADMIN");
    return tenant;
}
const join = (tenant: { uuid: string }, who: { uuid: string }, role: TenantRole, isActive = true) =>
    prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: who.uuid, slug: crypto.randomUUID(), role, isActive, payRate: 1500 } });
const storeIn = (tenant: { uuid: string }, name: string, data: object = {}) =>
    prisma.store.create({ data: { tenantUuid: tenant.uuid, name, slug: `${name.toLowerCase()}-${runId}`, city: "Mogadishu", timezone: "Africa/Mogadishu", ...data } });
const assign = (tenant: { uuid: string }, who: { uuid: string }, store: { uuid: string }, role: StoreRole, data: object = {}) =>
    prisma.userStore.create({ data: { tenantUuid: tenant.uuid, userUuid: who.uuid, storeUuid: store.uuid, role, ...data } });
// No quotas, so no limits
async function subscribe(tenant: { uuid: string }) {
    const plan = await prisma.plan.create({
        data: {
            name: `Login ${runId}`, slug: `login-${runId}`,
            versions: { create: { version: 1, priceMonthly: 0, features: {} } },
            prices: { create: { interval: "MONTHLY", amount: 0 } },
        },
        include: { versions: true, prices: true },
    });
    await prisma.subscription.create({
        data: {
            tenantUuid: tenant.uuid, planUuid: plan.uuid, planVersionUuid: plan.versions[0].uuid, planPriceUuid: plan.prices[0].uuid,
            subscriptionNumber: `SUB-${runId}`, status: "ACTIVE", interval: "MONTHLY", intervalCount: 1, taxExempt: false,
            currentPeriodStart: new Date(), currentPeriodEnd: new Date(Date.now() + 30 * 86_400_000), currentPeriodAmount: 0, price: 0, amount: 0,
        },
    });
}
const tokenFor = (who: { uuid: string; tokenVersion: number }) => signAccessToken({ userUuid: who.uuid, role: "CUSTOMER", tokenVersion: who.tokenVersion });
const storesOf = (membership: any) => membership.stores.map((s: any) => `${s.name}:${s.role}`).join();

async function main() {
    const dbHost = new URL(env.DATABASE_URL).hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }
    const app = express();
    app.set("trust proxy", 1);
    app.use(errorEnvelope);
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", authRoutes);
    app.use("/api/tenant", tenantRoutes);
    app.use("/api/store", storeRoutes);
    app.use("/api/staff", staffRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

    try {
        const owner = await user("Owner");
        const tenant = await tenantFor(owner, "Alpha");
        const north = await storeIn(tenant, "North");
        const south = await storeIn(tenant, "South", { active: false, status: "INACTIVE" });
        await storeIn(tenant, "Gone", { deletedAt: new Date() });
        const cashier = await user("Cashier", { isVerified: false });
        await join(tenant, cashier, "STAFF");
        await assign(tenant, cashier, north, "CASHIER");
        await assign(tenant, cashier, south, "BARISTA", { isActive: false });
        const rival = await user("Rival");
        const otherTenant = await tenantFor(rival, "Beta");
        const otherStore = await storeIn(otherTenant, "Elsewhere");

        console.log("\nAnyone with a password signs in");
        const byEmail = await login({ email: owner.email!.toUpperCase() });
        check("owner, email in capitals", `${byEmail.status} ${byEmail.body.user?.uuid === owner.uuid}`, "200 true");
        check("cashier who never verified their phone, by phone", (await login({ phoneNumber: cashier.phoneNumber })).status, 200);
        await subscribe(tenant);
        const created = await call("POST", "/staff", {
            token: tokenFor(owner), tenant: tenant.uuid,
            body: {
                storeUuid: north.uuid, storeUuids: [north.uuid], email: `Mixed.Case-${runId}@Login.test`, phoneNumber: newPhone(),
                firstName: "Mixed", lastName: "Case", pin: "4821", password: PASSWORD, role: "STAFF",
            },
        });
        check("staff added with capitals in their email", outcome(created), "201");
        check("  ...sign in", (await login({ email: `mixed.case-${runId}@login.test` })).status, 200);

        console.log("\nFailures look alike");
        const passwordless = await user("Otponly", { passwordHash: null });
        const wrong = await login({ email: cashier.email, password: "nope" });
        const unknown = await login({ email: `nobody-${runId}@login.test` });
        const none = await login({ email: passwordless.email });
        const bare = ({ body: { requestId: _, ...body } }: Reply) => JSON.stringify(body);
        check("wrong password", outcome(wrong), "401 INVALID_CREDENTIALS");
        check("unknown account and no password: same answer", bare(unknown) === bare(wrong) && bare(none) === bare(wrong), true);
        const time = async (body: object) => { const start = performance.now(); await login(body); return performance.now() - start; };
        const [known, notKnown] = [await time({ email: rival.email, password: "nope" }), await time({ phoneNumber: newPhone() })];
        check("  ...and an unknown one is hashed for too", notKnown > known / 3, true);
        check("neither email nor phone", outcome(await login({})), "400 VALIDATION_ERROR");
        check("banned", outcome(await login({ email: (await user("Banned", { isBanned: true })).email })), "403 ACCOUNT_BANNED");
        check("locked", outcome(await login({ email: (await user("Locked", { lockedUntil: new Date(Date.now() + 60_000) })).email })), "403 ACCOUNT_LOCKED");
        const guarded = await user("Guarded");
        await prisma.admin2FA.create({ data: { userUuid: guarded.uuid, secret: "x", enabled: true, verified: true } });
        const half = await login({ email: guarded.email });
        check("second factor still asked", `${half.body.requires2FA} ${"accessToken" in half.body}`, "true false");

        console.log("\nA first password");
        const set = (token: string | undefined, newPassword: unknown = PASSWORD) => call("POST", "/auth/password/set", { token, body: { newPassword } });
        const token = tokenFor(passwordless);
        check("no token", outcome(await set(undefined)), "401 AUTH_REQUIRED");
        check("too short", outcome(await set(token, "short")), "400 VALIDATION_ERROR");
        check("not text", outcome(await set(token, { set: "x" })), "400 VALIDATION_ERROR");
        const twice = await Promise.all([set(token), set(token)]);
        check("two at once", twice.map(outcome).sort().join(), "200,409 PASSWORD_ALREADY_SET");
        check("  ...still signed in", (await call("GET", "/auth/me", { token })).status, 200);
        check("  ...and it signs in", (await login({ email: passwordless.email })).status, 200);
        check("someone who has one", outcome(await set(tokenFor(cashier), "Taken-Over-1")), "409 PASSWORD_ALREADY_SET");
        check("  ...theirs is unchanged", (await prisma.user.findUniqueOrThrow({ where: { uuid: cashier.uuid } })).passwordHash === passwordHash, true);

        console.log("\n/auth/me");
        const me = async (who: typeof owner) => (await call("GET", "/auth/me", { token: tokenFor(who) })).body.data;
        const ownerMe = await me(owner);
        check("no token", outcome(await call("GET", "/auth/me")), "401 AUTH_REQUIRED");
        check("owner", `${ownerMe.tenantUsers[0].isOwner} ${ownerMe.tenantUsers[0].role} ${ownerMe.tenantUsers[0].tenant.status}`, "true TENANT_ADMIN ACTIVE");
        check("  ...every store, closed ones too, not deleted ones", storesOf(ownerMe.tenantUsers[0]), "North:ADMIN,South:ADMIN");
        const admin = await user("Admin");
        await join(tenant, admin, "TENANT_ADMIN");
        const adminMe = await me(admin);
        check("tenant admin", `${adminMe.tenantUsers[0].isOwner} ${storesOf(adminMe.tenantUsers[0])}`, "false North:ADMIN,South:ADMIN");
        const cashierMe = await me(cashier);
        check("cashier: only the store they're at now", `${cashierMe.tenantUsers[0].isOwner} ${storesOf(cashierMe.tenantUsers[0])}`, "false North:CASHIER");
        check("  ...fields of a store", JSON.stringify(cashierMe.tenantUsers[0].stores[0]), JSON.stringify({ uuid: north.uuid, name: "North", role: "CASHIER", timezone: "Africa/Mogadishu" }));
        check("  ...fields of a membership", Object.keys(cashierMe.tenantUsers[0]).sort().join(), "isOwner,role,stores,tenant,uuid");
        check("  ...fields of a tenant", Object.keys(cashierMe.tenantUsers[0].tenant).sort().join(), "name,slug,status,uuid");
        check("  ...no hash or PIN", /\$2[aby]\$|pin|password/i.test(JSON.stringify(cashierMe)), false);
        // Owner of one business, cashier in another, left a third
        await join(tenant, rival, "STAFF");
        await assign(tenant, rival, south, "CASHIER");
        await join(await tenantFor(await user("Third"), "Gamma"), rival, "STAFF", false);
        await prisma.tenant.update({ where: { uuid: otherTenant.uuid }, data: { status: "SUSPENDED" } });
        const both = (await me(rival)).tenantUsers.map((m: any) => `${m.tenant.name} ${m.isOwner} ${m.tenant.status} ${storesOf(m)}`).join("; ");
        check("two businesses stay apart", both, "Beta true SUSPENDED Elsewhere:ADMIN; Alpha false ACTIVE South:CASHIER");
        await prisma.tenant.update({ where: { uuid: otherTenant.uuid }, data: { status: "ACTIVE" } });

        console.log("\nOne shop's address");
        const wifi = randomIp();
        const crew = await Promise.all(Array.from({ length: 10 }, (_, i) => user(`Crew${i}`)));
        const signedIn: number[] = [];
        for (const one of crew) signedIn.push((await login({ email: one.email }, wifi)).status);
        check("ten people sign in", signedIn.every((s) => s === 200), true);
        const codes: string[] = [];
        for (const one of crew) codes.push(outcome(await call("POST", "/auth/login/request-otp", { body: { phoneNumber: one.phoneNumber }, ip: wifi })));
        check("  ...and ask for a code each", codes.every((s) => s === "200"), true);
        const guessed = await user("Guessed");
        const guesses: string[] = [];
        for (let i = 0; i < 6; i++) guesses.push(outcome(await login({ email: i % 2 ? guessed.email : guessed.email!.toUpperCase(), password: "nope" })));
        check("one account, wrong passwords from six addresses", guesses.join(), "401 INVALID_CREDENTIALS,".repeat(5) + "429 RATE_LIMITED");
        check("  ...with Retry-After", Number((await login({ email: guessed.email })).retryAfter) > 0, true);
        check("  ...others on the shop's address go on", (await login({ email: crew[0].email }, wifi)).status, 200);
        const forgot: string[] = [];
        for (let i = 0; i < 4; i++) forgot.push(outcome(await call("POST", "/auth/password/forgot", { body: { email: `nobody-${runId}@login.test` } })));
        check("forgot password, one email", forgot.join(), "200,200,200,429 RATE_LIMITED");
        const plus = newPhone();
        const texts: string[] = [];
        for (let i = 0; i < 6; i++) texts.push(outcome(await call("POST", "/auth/signup/request-otp", { body: { phoneNumber: i % 2 ? plus : plus.slice(1) } })));
        check("codes for one phone, with and without the +", texts.at(-1), "429 RATE_LIMITED");

        // What still holds while Redis is down
        const request = (phoneNumber: string, ipAddress: string) =>
            AuthService.requestLoginOtp({ phoneNumber, ipAddress }).then(() => "sent", (e: Error) => e.message);
        const [asker, sharer] = [await user("Asker"), await user("Sharer")];
        const direct: string[] = [];
        for (let i = 0; i < 6; i++) direct.push(await request(asker.phoneNumber, randomIp()));
        check("in the database: five codes per phone", direct.join(), "sent,sent,sent,sent,sent,RATE_LIMIT_EXCEEDED");
        const attempts = (ipAddress: string, count: number) => prisma.loginAttempt.createMany({
            data: Array.from({ length: count }, () => ({ phoneNumber: newPhone(), otpCode: "x", expiresAt: new Date(), ipAddress })),
        });
        const [busy, full] = [randomIp(), randomIp()];
        await attempts(busy, 59);
        await attempts(full, 60);
        check("  ...and sixty per address", `${await request(sharer.phoneNumber, busy)} ${await request(sharer.phoneNumber, full)}`, "sent RATE_LIMIT_EXCEEDED");
        const overHttp = await call("POST", "/auth/login/request-otp", { body: { phoneNumber: sharer.phoneNumber }, ip: full });
        check("  ...with Retry-After", `${outcome(overHttp)} ${Number(overHttp.retryAfter) > 0}`, "429 RATE_LIMIT_EXCEEDED true");

        console.log("\nInvitations");
        const invitation = (email: string) => prisma.tenantInvitation.create({
            data: { tenantUuid: tenant.uuid, email, role: "STAFF", token: crypto.randomBytes(32).toString("hex"), invitedBy: owner.uuid, expiresAt: new Date(Date.now() + 86_400_000) },
        });
        const invited = await invitation(`invited-${runId}@login.test`);
        const asOwner = { token: tokenFor(owner), tenant: tenant.uuid };
        const asRival = { token: tokenFor(rival), tenant: otherTenant.uuid };
        const revoke = (as: { token?: string; tenant: string }) => call("DELETE", `/tenant/staff/invitations/${invited.uuid}`, as);
        const statusNow = async () => (await prisma.tenantInvitation.findUniqueOrThrow({ where: { uuid: invited.uuid } })).status;
        const list = await call("GET", "/tenant/staff/invitations", asOwner);
        check("list", `${list.body.data.length} ${list.body.data[0].uuid === invited.uuid}`, "1 true");
        check("  ...without the token", "token" in list.body.data[0] || JSON.stringify(list.body).includes(invited.token), false);
        check("revoke, no token", outcome(await revoke({ tenant: tenant.uuid })), "401 AUTH_REQUIRED");
        check("revoke, cashier", outcome(await revoke({ token: tokenFor(cashier), tenant: tenant.uuid })), "403 INSUFFICIENT_ROLE");
        check("revoke, another business's owner", outcome(await revoke(asRival)), "404 INVITATION_NOT_FOUND");
        check("  ...still pending", await statusNow(), "PENDING");
        check("revoke, its own owner", `${outcome(await revoke(asOwner))} ${await statusNow()}`, "200 REVOKED");
        check("  ...again", outcome(await revoke(asOwner)), "404 INVITATION_NOT_FOUND");
        const joined = await invitation(`joined-${runId}@login.test`);
        await prisma.tenantInvitation.update({ where: { uuid: joined.uuid }, data: { status: "ACCEPTED" } });
        const late = await call("DELETE", `/tenant/staff/invitations/${joined.uuid}`, asOwner);
        check("revoke an accepted one", `${outcome(late)} ${(await prisma.tenantInvitation.findUniqueOrThrow({ where: { uuid: joined.uuid } })).status}`, "404 INVITATION_NOT_FOUND ACCEPTED");

        console.log("\nOpening hours");
        const day = { dayOfWeek: "MONDAY", openTime: "08:00", closeTime: "17:30" };
        const setDay = (body: object) => call("PUT", `/store/${north.uuid}/hours`, { ...asOwner, body: { ...day, ...body } });
        const rows = () => prisma.storeOpeningHour.count({ where: { storeUuid: north.uuid } });
        for (const [label, body] of [
            ["8:00", { openTime: "8:00" }], ["24:00", { closeTime: "24:00" }], ["12:60", { closeTime: "12:60" }], ["text around it", { openTime: "08:00\n" }],
            ["a number", { openTime: 800 }], ["no closing time", { closeTime: null }], ["closing before opening", { openTime: "18:00", closeTime: "02:00" }], ["no such day", { dayOfWeek: "FUNDAY" }],
        ] as const) check(label, outcome(await setDay(body)), "400 VALIDATION_ERROR");
        const mixed = await call("PUT", `/store/${north.uuid}/hours/bulk`, { ...asOwner, body: { schedule: [day, { ...day, dayOfWeek: "TUESDAY", openTime: "25:00" }] } });
        check("a week with one bad day", `${outcome(mixed)} ${mixed.body.error.details?.[0]?.field}`, "400 VALIDATION_ERROR schedule.1.openTime");
        check("  ...nothing saved so far", await rows(), 0);
        check("00:00 to 23:59", (await setDay({ openTime: "00:00", closeTime: "23:59" })).status, 200);
        check("closed, without times", (await setDay({ openTime: null, closeTime: null, isClosed: true })).status, 200);
        check("another business's store", outcome(await call("PUT", `/store/${otherStore.uuid}/hours`, { ...asOwner, body: day })), "404 STORE_NOT_FOUND");
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Mogadishu" }).format(new Date());
        const except = (body: object) => call("POST", `/store/${north.uuid}/hours/exceptions`, { ...asOwner, body: { exceptionDate: today, reason: "Eid", ...body } });
        check("exception with bad hours", outcome(await except({ isClosed: false, openTime: "9", closeTime: "12:00" })), "400 VALIDATION_ERROR");
        check("exception, open without hours", outcome(await except({ isClosed: false })), "400 VALIDATION_ERROR");
        check("exception, not a date", outcome(await except({ exceptionDate: "tomorrow" })), "400 VALIDATION_ERROR");
        check("closed today", (await except({})).status, 201);
        const listed = await call("GET", `/store/${north.uuid}/hours/exceptions`, asOwner);
        check("  ...is in the list", listed.body.data.map((e: any) => e.exceptionDate).join(), `${today}T00:00:00.000Z`);
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-password-login failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
