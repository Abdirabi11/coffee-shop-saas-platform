// LOCAL INPUT, PASSWORD RESET AND INVITATION EMAIL CHECKS
// Mounts the real body middleware (in server.ts order) and routers in a
// throwaway Express app and calls them over HTTP. Every run creates its own
// users and tenant (left behind, tagged with the run id).
//
// Covers: text is stored as typed; dangerous keys are dropped and secrets are
// not trimmed; passwords hashed while input was HTML-escaped still work;
// forgot/reset password end to end; no account is revealed or touched by an
// unknown email; the invitation email; webhook bodies stay raw.
//
//   npx tsx scripts/test-input-and-reset.ts
//
// Exits non-zero if any check fails. Local databases only. No email is sent.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();

process.env.LOG_LEVEL ??= "fatal";
process.env.APP_URL = "http://app.test";
// Signatures are checked locally with this secret; Stripe is never called
process.env.STRIPE_SECRET_KEY = "sk_test_local";
process.env.STRIPE_WEBHOOK_SECRET = "whsec_local_test";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: cookieParser } = await import("cookie-parser");
const { default: bcryptjs } = await import("bcryptjs");
const { default: validator } = await import("validator");
const { default: Stripe } = await import("stripe");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { rawBodyParser } = await import("../src/middlewares/rawBodyParser.middleware.ts");
const { sanitizeInput } = await import("../src/middlewares/sanitization.middleware.ts");
const { EmailService } = await import("../src/services/notification/Email.service.ts");
const { default: authRoutes } = await import("../src/routes/auth/auth.routes.ts");
const { default: tenantRoutes } = await import("../src/routes/tenant/tenant.routes.ts");
const { default: subscriptionRoutes } = await import("../src/routes/billing/subscription.routes.ts");
const { default: storeRoutes } = await import("../src/routes/store/store.routes.ts");
const { default: paymentRoutes } = await import("../src/routes/payment/Payment.routes.ts");

// Records what would be sent
const sentMail: Array<{ to: string; subject: string; html: string }> = [];
(EmailService as any).transporter = {
    sendMail: async (mail: any) => {
        sentMail.push({ to: mail.to, subject: mail.subject, html: mail.html });
        return { messageId: `test-${sentMail.length}` };
    },
};

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const newPhone = () => `+1666${crypto.randomInt(10_000_000, 99_999_999)}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

type Reply = { status: number; body: any };
let base = "";
// Each call comes from its own address, out of reach of the per-IP limiters
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;
async function post(path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": randomIp(), ...headers },
        body: typeof body === "string" ? body : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) };
}
const errorCode = (res: Reply) => res.body?.error?.code ?? res.body?.error;

async function admin(name: string, data: object) {
    return prisma.user.create({
        data: { phoneNumber: newPhone(), firstName: name, lastName: "INPUT", globalRole: "ADMIN", isVerified: true, email: `${name.toLowerCase()}-${runId}@input.test`, ...data },
    });
}
const find = (uuid: string) => prisma.user.findUniqueOrThrow({ where: { uuid } });

async function login(email: string, password: string) {
    // Two tokens signed for one user in the same second are identical and
    // clash on RefreshToken.token
    await sleep(1001 - (Date.now() % 1000));
    return post("/api/auth/login/password", { email, password });
}

// Forgot-password answers without waiting for the email
async function mailTo(address: string, from: number) {
    for (let i = 0; i < 40; i++) {
        const mail = sentMail.slice(from).find((m) => m.to === address);
        if (mail) return mail;
        await sleep(50);
    }
    return undefined;
}

async function main() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }

    const app = express();
    app.set("trust proxy", 1);
    app.use("/api/payments/webhooks/stripe", rawBodyParser);
    app.use("/raw-echo", rawBodyParser);
    app.use(express.json());
    app.use(cookieParser());
    app.use(sanitizeInput);
    app.post("/echo", (req, res) => void res.json(req.body));
    app.post("/raw-echo", (req, res) => void res.json({
        isBuffer: Buffer.isBuffer(req.body),
        bodyHex: Buffer.isBuffer(req.body) ? req.body.toString("hex") : null,
        rawHex: req.rawBody?.toString("hex"),
    }));
    app.use("/api", authRoutes);
    app.use("/api/tenant", tenantRoutes);
    app.use("/api/subscriptions", subscriptionRoutes);
    app.use("/api/store", storeRoutes);
    app.use("/api/payments", paymentRoutes);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    try {
        console.log("\nBodies are cleaned, not rewritten");
        const echoed = (await post("/echo", `{
            "name": "  Joe's <Café> & Bar  ", "tags": [" a/b ", 7], "nested": { "$gt": "", "note": " x ", "__proto__": { "admin": true } },
            "password": "  a&b/c'd  ", "code": " 12 ", "token": " t ", "managerPin": " 1 ", "newPin": " 2 ",
            "__proto__": { "admin": true }, "$where": "1", "constructor": { "x": 1 }, "prototype": { "x": 1 }, "count": 3, "empty": null
        }`)).body;
        check("keys left", Object.keys(echoed).join(), "name,tags,nested,password,code,token,managerPin,newPin,count,empty");
        check("  ...nested keys left", Object.keys(echoed.nested).join(), "note");
        check("text trimmed, not escaped", echoed.name, "Joe's <Café> & Bar");
        check("  ...in arrays and objects too", JSON.stringify([echoed.tags, echoed.nested.note]), '[["a/b",7],"x"]');
        check("secrets untouched", JSON.stringify([echoed.password, echoed.code, echoed.token, echoed.managerPin, echoed.newPin]), '["  a&b/c\'d  "," 12 "," t "," 1 "," 2 "]');
        check("other values untouched", JSON.stringify([echoed.count, echoed.empty]), "[3,null]");

        console.log("\nTenant and store are stored as typed");
        const shopName = "Joe's Café & Bar";
        const owner = await admin("Owner", {});
        const auth = { authorization: `Bearer ${signAccessToken({ userUuid: owner.uuid, role: "ADMIN", tokenVersion: owner.tokenVersion })}` };
        const createdTenant = await post("/api/tenant", { name: shopName }, auth);
        check("create tenant", createdTenant.status, 201);
        const tenantUuid: string = createdTenant.body.data.tenantUuid;
        const plan = await prisma.plan.create({ data: { name: `Input ${runId}`, slug: `input-${runId}` } });
        await prisma.planVersion.create({ data: { planUuid: plan.uuid, version: 1, priceMonthly: 0, features: {} } });
        await prisma.planPrice.create({ data: { planUuid: plan.uuid, interval: "MONTHLY", amount: 0 } });
        for (const quotaKey of ["maxStores", "maxStaff"]) {
            await prisma.planQuota.create({ data: { planUuid: plan.uuid, quotaKey, quotaName: quotaKey, limit: 10 } });
        }
        const inTenant = { ...auth, "x-tenant-uuid": tenantUuid };
        check("subscribe", (await post("/api/subscriptions", { planUuid: plan.uuid, interval: "MONTHLY" }, inTenant)).status, 201);
        const createdStore = await post("/api/store", { name: shopName, city: "Mogadishu", address: "12/4 Maka Al-Mukarama", timezone: "Africa/Mogadishu" }, inTenant);
        check("create store", `${createdStore.status} ${errorCode(createdStore) ?? ""}`.trim(), "201");
        const store = await prisma.store.findFirst({ where: { tenantUuid } });
        check("  ...name", store?.name, shopName);
        check("  ...timezone", store?.timezone, "Africa/Mogadishu");
        check("  ...address", store?.address, "12/4 Maka Al-Mukarama");
        check("  ...tenant name", (await prisma.tenant.findUniqueOrThrow({ where: { uuid: tenantUuid } })).name, shopName);

        console.log("\nPasswords hashed while input was escaped");
        const raw = "a&b/c'd";
        const legacy = await admin("Legacy", { passwordHash: await bcryptjs.hash(validator.escape(raw).trim(), 4) });
        check("wrong password", (await login(legacy.email!, "a&b/c'x")).status, 401);
        check("first login with the raw password", (await login(legacy.email!, raw)).status, 200);
        const rehashed = (await find(legacy.uuid)).passwordHash!;
        check("  ...rehashed from the raw password", rehashed !== legacy.passwordHash && (await bcryptjs.compare(raw, rehashed)), true);
        check("second login", (await login(legacy.email!, raw)).status, 200);
        check("  ...hash left alone", (await find(legacy.uuid)).passwordHash === rehashed, true);
        const legacy2 = await admin("LegacyChange", { passwordHash: legacy.passwordHash });
        const changed = await post("/api/auth/password/change", { currentPassword: raw, newPassword: "New/Brew&43" },
            { authorization: `Bearer ${signAccessToken({ userUuid: legacy2.uuid, role: "ADMIN", tokenVersion: legacy2.tokenVersion })}` });
        check("password change from an escaped hash", changed.status, 200);
        check("  ...new password logs in", (await login(legacy2.email!, "New/Brew&43")).status, 200);

        console.log("\nForgot and reset password");
        const oldHash = await bcryptjs.hash("Old-Brew-42", 4);
        // Both columns set, as an account from before passwordHash would have
        const r = await admin("Reset", { passwordHash: oldHash, password: oldHash, failedLoginAttempts: 4 });
        const forgot = (email: unknown) => post("/api/auth/password/forgot", { email });
        const reset = (token: unknown, newPassword: unknown) => post("/api/auth/password/reset", { token, newPassword });
        let mark = sentMail.length;
        const known = await forgot(r.email!.toUpperCase());
        check("forgot, email in capitals", known.status, 200);
        const mail = await mailTo(r.email!, mark);
        const token = mail?.html.match(/reset-password\?token=([0-9a-f]{64})/)?.[1];
        check("  ...reset link emailed", !!token, true);
        check("  ...only the token's hash is stored", (await find(r.uuid)).resetToken === crypto.createHash("sha256").update(token ?? "").digest("hex"), true);

        const weak = await reset(token, "short");
        check("weak password", `${weak.status} ${errorCode(weak)}`, "400 PASSWORD_TOO_WEAK");
        await prisma.user.update({ where: { uuid: r.uuid }, data: { lockedUntil: new Date(Date.now() + 600_000) } });
        const newPassword = "New/Brew & 'Co'";
        const twice = await Promise.all([reset(token, newPassword), reset(token, newPassword)]);
        check("same token twice in parallel", twice.map((t) => t.status).sort().join(), "200,400");
        const after = await find(r.uuid);
        check("  ...legacy column cleared", after.password === null, true);
        check("  ...lockout cleared", `${after.failedLoginAttempts} ${after.lockedUntil}`, "0 null");
        const reused = await reset(token, "Another-Brew-44");
        check("token used again", `${reused.status} ${errorCode(reused)}`, "400 INVALID_OR_EXPIRED_TOKEN");
        check("old password", (await login(r.email!, "Old-Brew-42")).status, 401);
        check("new password", (await login(r.email!, newPassword)).status, 200);

        mark = sentMail.length;
        await forgot(r.email!);
        const expiredToken = (await mailTo(r.email!, mark))?.html.match(/token=([0-9a-f]{64})/)?.[1];
        await prisma.user.update({ where: { uuid: r.uuid }, data: { resetTokenExpiry: new Date(Date.now() - 1000) } });
        const expired = await reset(expiredToken, "Another-Brew-44");
        check("expired token", `${expired.status} ${errorCode(expired)}`, "400 INVALID_OR_EXPIRED_TOKEN");

        console.log("\nForgot password gives nothing away");
        const banned = await admin("Banned", { passwordHash: oldHash, isBanned: true });
        const users = async () => {
            const { _count, _max } = await prisma.user.aggregate({ _count: true, _max: { updatedAt: true } });
            return `${_count} users, last change ${_max.updatedAt?.toISOString()}`;
        };
        const before = await users();
        mark = sentMail.length;
        const unknown = await forgot(`nobody-${runId}@input.test`);
        const forBanned = await forgot(banned.email);
        await sleep(200);
        check("unknown email", unknown.status, 200);
        check("banned account", forBanned.status, 200);
        check("  ...same body for all three", new Set([known, unknown, forBanned].map((x) => JSON.stringify(x.body))).size, 1);
        check("  ...no User row changed", await users(), before);
        check("  ...no email sent", sentMail.length, mark);
        check("email sent as an object", (await forgot({ contains: "" })).status, 400);
        check("token sent as an object", (await reset({ contains: "" }, "Another-Brew-44")).status, 400);

        console.log("\nInvitation email");
        await prisma.tenant.update({ where: { uuid: tenantUuid }, data: { name: "<b>x</b>" } });
        mark = sentMail.length;
        const invitee = `barista-${runId}@input.test`;
        const invited = await post("/api/tenant/staff/invite", { email: invitee, role: "STAFF", storeUuids: store ? [store.uuid] : [] }, inTenant);
        check("invite", invited.status, 201);
        const invitation = await mailTo(invitee, mark);
        check("  ...link to accept it", /href="http:\/\/app\.test\/accept-invite\?token=[0-9a-f]{64}"/.test(invitation?.html ?? ""), true);
        check("  ...no raw JSON", /<pre>|inviteLink|\{/.test(invitation?.html ?? "{"), false);
        check("  ...tenant name escaped", invitation?.html.includes("&lt;b&gt;x&lt;/b&gt;") === true && !invitation.html.includes("<b>x"), true);

        console.log("\nEvery template escapes its values");
        const nasty = `"><img src=x>&'`;
        const fields: Record<string, string[]> = {
            "email-verification": ["verificationLink", "expiresIn"],
            "otp-verification": ["otp", "expiresIn"],
            "password-reset": ["resetLink", "expiresIn"],
            "password-changed": ["timestamp"],
            "tenant-invitation": ["tenantName", "role", "inviteLink", "expiresIn"],
            "no-such-template": ["anything"],
        };
        for (const [template, names] of Object.entries(fields)) {
            await EmailService.send({ to: "x@input.test", subject: "x", template, data: Object.fromEntries(names.map((n) => [n, nasty])) });
            check(template, sentMail.at(-1)!.html.includes("<img"), false);
        }

        console.log("\nWebhook bodies stay raw");
        // Spacing and characters any re-serialising or escaping would change
        const eventId = `evt_input_${runId}`;
        const payload = `{ "id": "${eventId}",  "object": "event", "type": "test.unhandled",\n "data": { "object": { "note": " <Joe's> & 'Co'/é " } } }`;
        const hex = Buffer.from(payload).toString("hex");
        const seen = (await post("/raw-echo", payload)).body;
        check("body after the sanitizer is the exact buffer", seen.isBuffer && seen.bodyHex === hex, true);
        check("  ...and so is rawBody", seen.rawHex === hex, true);
        const signature = Stripe.webhooks.generateTestHeaderString({ payload, secret: process.env.STRIPE_WEBHOOK_SECRET! });
        const hook = await post("/api/payments/webhooks/stripe", payload, { "stripe-signature": signature });
        check("signed Stripe event accepted", hook.status, 200);
        const forged = await post("/api/payments/webhooks/stripe", payload.replace("  ", " "), { "stripe-signature": signature });
        check("  ...one byte less is refused", forged.status, 401);
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-input-and-reset failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
