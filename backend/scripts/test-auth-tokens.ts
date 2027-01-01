// LOCAL REFRESH TOKEN CHECKS
// Mounts the real auth and security routers in a throwaway Express app and
// calls them over HTTP. Every run creates its own users and tenants (left
// behind, tagged with the run id).
//
// Covers: how a refresh token travels for web and native clients; one lifetime
// for JWT, row, session and cookie; only hashes stored; rotation, the
// lost-response grace, replays and races; revocations reach refresh tokens;
// lockouts work for accounts without a tenant; fraud reviews stay in their tenant.
//
//   npx tsx scripts/test-auth-tokens.ts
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
const { default: bcrypt } = await import("bcrypt");
const { default: jwt } = await import("jsonwebtoken");
const { default: prisma } = await import("../src/config/prisma.ts");
const { env } = await import("../src/config/env.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { SessionService } = await import("../src/services/auth/Session.service.ts");
const { TokenService } = await import("../src/services/auth/Token.service.ts");
const { FraudService } = await import("../src/services/security/Fraud.service.ts");
const { SMSService } = await import("../src/services/notification/Sms.service.ts");
const { default: authRoutes } = await import("../src/routes/auth/auth.routes.ts");
const { default: securityRoutes } = await import("../src/routes/auth/security.routes.ts");

const smsCodes = new Map<string, string>();
(SMSService as any).send = async ({ to, message }: { to: string; message: string }) => {
    smsCodes.set(to, message.match(/\d{4,8}/)![0]);
    return { success: true };
};

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const DAY = 24 * 60 * 60 * 1000;
const PASSWORD = "Brew-Strong-42";
const passwordHash = await bcrypt.hash(PASSWORD, 4);
const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const sha256 = (value: string) => crypto.createHash("sha256").update(value).digest("hex");
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;

let base = "";
type Reply = { status: number; body: any; raw: string; setCookies: string[]; cookie?: string };
async function call(method: "GET" | "POST", path: string, body: unknown, headers: Record<string, string> = {}): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: { "x-forwarded-for": randomIp(), ...(body !== undefined && { "content-type": "application/json" }), ...headers },
        ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const setCookies = res.headers.getSetCookie();
    const live = setCookies.find((c) => /^refreshToken=[^;]/.test(c));
    const raw = await res.text();
    let parsed: any = null;
    try { parsed = JSON.parse(raw); } catch { /* not JSON */ }
    return { status: res.status, body: parsed, raw, setCookies, cookie: live && decodeURIComponent(live.split(";")[0].slice("refreshToken=".length)) };
}
const outcome = (res: Reply) => `${res.status} ${res.body?.error?.code ?? ""}`.trim();

async function user(name: string, data: object = {}) {
    return prisma.user.create({
        data: { phoneNumber: `+1888${crypto.randomInt(10_000_000, 99_999_999)}`, firstName: name, lastName: "TOKENS", globalRole: "ADMIN", isVerified: true, email: `${name.toLowerCase()}-${runId}@tokens.test`, passwordHash, ...data },
    });
}
async function tenantFor(owner: { uuid: string }, name: string) {
    const slug = `${name.toLowerCase()}-${runId}`;
    const tenant = await prisma.tenant.create({ data: { name, slug, email: `${slug}@tokens.test`, ownerUuid: owner.uuid } });
    await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, slug, role: "TENANT_ADMIN" } });
    return tenant;
}

const device = (id: string) => ({ "x-device-id": id, "x-fingerprint": id });
const login = (who: { email: string | null }, headers: Record<string, string> = {}) =>
    call("POST", "/auth/login/password", { email: who.email, password: PASSWORD }, headers);
const rotateBody = (refreshToken: unknown, headers: Record<string, string> = {}) => call("POST", "/auth/token/rotate", { refreshToken }, headers);
const rotateCookie = (token: string, headers: Record<string, string> = {}) =>
    call("POST", "/auth/token/rotate", undefined, { cookie: `refreshToken=${encodeURIComponent(token)}`, ...headers });
const rowOf = (token: string) => prisma.refreshToken.findUniqueOrThrow({ where: { token: sha256(token) }, include: { sessions: true } });
const active = (userUuid: string) => prisma.refreshToken.count({ where: { userUuid, status: "ACTIVE" } });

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
    app.use("/api", securityRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

    try {
        const owner = await user("Owner");
        const tenant = await tenantFor(owner, "Alpha");
        const native = (id: string) => ({ "x-client-type": "native", ...device(id) });

        console.log("\nWeb: cookie only");
        for (const [label, headers] of [["x-client-type: web", { "x-client-type": "web" }], ["no x-client-type", {}]] as const) {
            const res = await login(owner, headers);
            check(`login, ${label}`, res.status, 200);
            check("  ...cookie", !!res.cookie, true);
            check("  ...nothing in the body", "refreshToken" in res.body || res.raw.includes(res.cookie ?? "-"), false);
        }
        // A user agent says nothing about the lifetime any more
        const web = await login(owner, { "x-client-type": "web", "user-agent": "Mozilla (iPhone; Mobile)", ...device("web-1") });
        const attrs = web.setCookies.find((c) => /^refreshToken=[^;]/.test(c)) ?? "";
        check("cookie attributes", ["HttpOnly", "SameSite=Strict", "Path=/api/auth", "Max-Age=604800"].filter((a) => !attrs.split("; ").includes(a)).join() || "all", "all");
        check("old path / cookie cleared", web.setCookies.some((c) => c.startsWith("refreshToken=;") && c.split("; ").includes("Path=/")), true);

        console.log("\nOne lifetime, and only hashes stored");
        const phone = await login(owner, native("phone-1"));
        for (const [type, token, days] of [["web", web.cookie!, 7], ["native", phone.body.refreshToken as string, 30]] as const) {
            const claims = jwt.decode(token) as any;
            const row = await rowOf(token);
            check(`${type}: exp = expiresAt = session expiry`, new Set([claims.exp * 1000, row.expiresAt.getTime(), row.sessions[0].expiresAt.getTime()]).size, 1);
            check(`  ...${days} days`, Math.round((row.expiresAt.getTime() - row.createdAt.getTime()) / DAY), days);
            check("  ...client type stored", row.clientType, type);
            check("  ...raw token not stored", await prisma.refreshToken.count({ where: { token } }), 0);
        }
        // Five: all that one account gets in 15 minutes
        const burster = await user("Burst");
        const burst = await Promise.all(Array.from({ length: 5 }, (_, i) => login(burster, native(`burst-${i}`))));
        check("five logins at once", burst.map((r) => r.status).join(), "200,200,200,200,200");
        check("  ...tokens all differ", new Set(burst.map((r) => r.body.refreshToken)).size, 5);

        console.log("\nNative: body only");
        check("login sets no cookie", phone.setCookies.length, 0);
        const rotated = await rotateBody(phone.body.refreshToken, device("phone-1"));
        check("rotate", rotated.status, 200);
        check("  ...new token in the body", typeof rotated.body.refreshToken === "string" && rotated.body.refreshToken !== phone.body.refreshToken, true);
        check("  ...no cookie", rotated.setCookies.length, 0);
        check("  ...still 30 days", (await rowOf(rotated.body.refreshToken)).clientType, "native");
        check("  ...access token keeps the tenant", (jwt.decode(rotated.body.accessToken) as any).tenantUuid, tenant.uuid);

        console.log("\nA cookie token never reaches the body");
        const noHeader = await rotateCookie(web.cookie!, device("web-1"));
        check("rotate without x-client-type", outcome(noHeader), "400 CLIENT_TYPE_REQUIRED");
        check("  ...token still good", (await rowOf(web.cookie!)).status, "ACTIVE");
        const pretending = await rotateCookie(web.cookie!, { "x-client-type": "native", ...device("web-1") });
        check("rotate claiming to be native", pretending.status, 200);
        check("  ...cookie, not body", !!pretending.cookie && !pretending.raw.includes(pretending.cookie) && !("refreshToken" in pretending.body), true);
        check("  ...stays a 7-day web token", (await rowOf(pretending.cookie!)).clientType, "web");
        const changer = await user("Changer");
        const changerLogin = await login(changer, { "x-client-type": "web" });
        const change = await call("POST", "/auth/password/change", { currentPassword: PASSWORD, newPassword: "Another-Brew-43" }, {
            authorization: `Bearer ${changerLogin.body.accessToken}`, cookie: `refreshToken=${changerLogin.cookie}`, "x-client-type": "native",
        });
        check("password change claiming to be native", `${change.status} ${!!change.cookie} ${"refreshToken" in change.body}`, "200 true false");

        console.log("\nOther ways in use the same rules");
        const otpUser = await user("Otp");
        for (const [type, headers] of [["web", { "x-client-type": "web" }], ["native", native("otp")]] as const) {
            const { body } = await call("POST", "/auth/login/request-otp", { phoneNumber: otpUser.phoneNumber });
            const res = await call("POST", "/auth/login/verify", { attemptUuid: body.attemptUuid, code: smsCodes.get(otpUser.phoneNumber) }, headers);
            check(`OTP login, ${type}: body token, cookie`, `${typeof res.body.refreshToken} ${!!res.cookie}`, type === "web" ? "undefined true" : "string false");
        }
        const bio = await user("Bio");
        const biometricToken = crypto.randomBytes(32).toString("hex");
        await prisma.biometricAuth.create({ data: { userUuid: bio.uuid, deviceId: "bio", deviceFingerprint: "bio", biometricType: "FACE_ID", tokenHash: sha256(biometricToken), publicKey: "k", enabled: true, expiresAt: new Date(Date.now() + DAY) } });
        const bioLogin = await call("POST", "/auth/login/biometric", { deviceId: "bio", biometricToken }, native("bio"));
        check("biometric login, native", `${bioLogin.status} ${typeof bioLogin.body?.refreshToken}`, "200 string");
        check("  ...no password hash in the reply", bioLogin.raw.includes(passwordHash), false);

        console.log("\nLost response");
        const lost = await user("Lost");
        const t1 = (await login(lost, native("lost"))).body.refreshToken;
        const t2 = (await rotateBody(t1, device("lost"))).body.refreshToken;
        const retry = await rotateBody(t1, device("lost"));
        check("same token again, same device", retry.status, 200);
        check("  ...the unseen token is revoked", (await rowOf(t2)).status, "REVOKED");
        check("  ...one usable token", await active(lost.uuid), 1);
        const t3 = await rotateBody(retry.body.refreshToken, device("lost"));
        check("  ...which works", t3.status, 200);
        const late = await rotateBody(t1, device("lost"));
        check("again once the replacement was used", outcome(late), "401 TOKEN_REUSE_DETECTED");
        check("  ...family revoked", await active(lost.uuid), 0);

        console.log("\nReplays");
        const replay = async (name: string, firstDevice: string, secondDevice: string, ageMs = 0) => {
            const who = await user(name);
            const first = (await login(who, native(firstDevice))).body.refreshToken;
            await rotateBody(first, device(firstDevice));
            if (ageMs) await prisma.refreshToken.update({ where: { token: sha256(first) }, data: { revokedAt: new Date(Date.now() - ageMs) } });
            const res = await rotateBody(first, device(secondDevice));
            const sessions = await prisma.session.count({ where: { userUuid: who.uuid, status: "ACTIVE" } });
            return { who, result: `${outcome(res)}, ${await active(who.uuid)} tokens, ${sessions} sessions` };
        };
        const dead = "401 TOKEN_REUSE_DETECTED, 0 tokens, 0 sessions";
        const stolen = await replay("Stolen", "victim", "thief");
        check("from another device", stolen.result, dead);
        const fraud = await prisma.fraudEvent.findFirst({ where: { userUuid: stolen.who.uuid } });
        check("  ...fraud event without a tenant or store", `${fraud?.type} ${fraud?.tenantUuid} ${fraud?.storeUuid}`, "ACCOUNT_TAKEOVER_ATTEMPT null null");
        check('device "unknown" gets no grace', (await replay("Unknown", "unknown", "unknown")).result, dead);
        check("after 60 seconds", (await replay("Slow", "slow", "slow", 61_000)).result, dead);
        const out = await user("Out");
        const outToken = (await login(out, native("out"))).body.refreshToken;
        await call("POST", "/auth/logout", { refreshToken: outToken });
        check("after logout", outcome(await rotateBody(outToken, device("out"))), "401 TOKEN_REUSE_DETECTED");
        check("  ...a stale client, not fraud", await prisma.fraudEvent.count({ where: { userUuid: out.uuid } }), 0);

        console.log("\nRaces");
        const racer = await user("Racer");
        const raceToken = (await login(racer, native("race"))).body.refreshToken;
        const race = await Promise.all(Array.from({ length: 20 }, () => rotateBody(raceToken, device("race"))));
        check("20 rotates of one token, server errors", race.filter((r) => r.status >= 500).length, 0);
        check("  ...usable tokens left", await active(racer.uuid), 1);
        check("  ...active sessions left", await prisma.session.count({ where: { userUuid: racer.uuid, status: "ACTIVE" } }), 1);
        // A thief replays an old token while the owner rotates the live one
        let survivors = 0;
        for (let i = 0; i < 8; i++) {
            const who = await user(`Pair${i}`);
            const a = (await login(who, native("p"))).body.refreshToken;
            const b = (await rotateBody(a, device("p"))).body.refreshToken;
            await Promise.all([rotateBody(b, device("p")), rotateBody(a, device("thief"))]);
            survivors += await active(who.uuid);
        }
        check("replay racing a rotation, tokens surviving", survivors, 0);

        console.log("\nBad tokens are 401, not 500");
        check("garbage", outcome(await rotateBody("bad")), "401 INVALID_REFRESH_TOKEN");
        check("not a string", outcome(await rotateBody({ contains: "" })), "400 VALIDATION_ERROR");
        check("none", outcome(await call("POST", "/auth/token/rotate", {})), "400 REFRESH_TOKEN_REQUIRED");
        const forgotten = jwt.sign({ userUuid: owner.uuid, tokenVersion: 1 }, env.REFRESH_TOKEN_SECRET, { expiresIn: "1d" });
        check("signed but not stored (sessions from before this change)", outcome(await rotateBody(forgotten)), "401 TOKEN_NOT_FOUND");
        const bumped = await user("Bumped");
        const bumpedToken = (await login(bumped, native("b"))).body.refreshToken;
        await prisma.user.update({ where: { uuid: bumped.uuid }, data: { tokenVersion: { increment: 1 } } });
        check("old token version", outcome(await rotateBody(bumpedToken, device("b"))), "401 TOKEN_VERSION_MISMATCH");
        const failed = await rotateCookie("bad", { "x-client-type": "web" });
        check("bad cookie is cleared", failed.setCookies.some((c) => c.startsWith("refreshToken=;") && c.split("; ").includes("Path=/api/auth")), true);

        console.log("\nLogout");
        const leaver = await user("Leaver");
        const leaving = await login(leaver, { "x-client-type": "web" });
        const logout = await call("POST", "/auth/logout", undefined, { cookie: `refreshToken=${leaving.cookie}` });
        check("with only the cookie", logout.status, 200);
        check("  ...token revoked", await active(leaver.uuid), 0);
        check("  ...both cookie paths cleared", logout.setCookies.map((c) => c.split("; ").find((a) => a.startsWith("Path="))).sort().join(), "Path=/,Path=/api/auth");

        console.log("\nRevoking everything reaches refresh tokens");
        const risky = await user("Risky");
        await login(risky, native("r"));
        await SessionService.revokeAllForUser({ userUuid: risky.uuid, revokedBy: "SYSTEM", reason: "High-risk login behavior — sessions revoked automatically" }).catch(() => {});
        check("high-risk login, tokens left", await active(risky.uuid), 0);
        const bump = await user("Bump");
        await login(bump, native("r"));
        await TokenService.invalidateAllTokens(bump.uuid).catch(() => {});
        check("invalidateAllTokens, tokens left", await active(bump.uuid), 0);

        console.log("\nLockout");
        const locked = await user("Locked", { failedLoginAttempts: 9 });
        await FraudService.recordLoginBruteForce({ userUuid: locked.uuid, tenantUuid: null as any, ipAddress: "10.0.0.1" });
        const lockMinutes = Math.round((((await prisma.user.findUniqueOrThrow({ where: { uuid: locked.uuid } })).lockedUntil?.getTime() ?? 0) - Date.now()) / 60_000);
        check("tenth failure without a tenant locks, minutes", lockMinutes, 15);
        check("  ...event recorded", await prisma.fraudEvent.count({ where: { userUuid: locked.uuid, tenantUuid: null } }), 1);
        const lockedToo = await user("LockedToo", { failedLoginAttempts: 9 });
        await FraudService.recordLoginBruteForce({ userUuid: lockedToo.uuid, tenantUuid: tenant.uuid, ipAddress: "10.0.0.1" });
        check("with a tenant, an alert too", await prisma.adminAlert.count({ where: { tenantUuid: tenant.uuid } }), 1);

        console.log("\nFraud reviews stay in their tenant");
        const other = await user("Other");
        const otherTenant = await tenantFor(other, "Beta");
        const event = (tenantUuid: string | null) => prisma.fraudEvent.create({ data: { tenantUuid, userUuid: owner.uuid, type: "SUSPICIOUS_DEVICE", severity: "LOW", reason: "test" } });
        const own = await event(tenant.uuid);
        const none = await event(null);
        const as = (who: typeof owner, tenantUuid: string) => ({ authorization: `Bearer ${signAccessToken({ userUuid: who.uuid, role: "ADMIN", tokenVersion: who.tokenVersion })}`, "x-tenant-uuid": tenantUuid });
        const review = (uuid: string, headers: Record<string, string>) => call("POST", `/security/fraud/${uuid}/review`, { status: "FALSE_POSITIVE" }, headers);
        const statusOf = async (uuid: string) => (await prisma.fraudEvent.findUniqueOrThrow({ where: { uuid } })).status;
        check("another tenant's reviewer", outcome(await review(own.uuid, as(other, otherTenant.uuid))), "404 NOT_FOUND");
        check("  ...event unchanged", await statusOf(own.uuid), "PENDING");
        check("an event with no tenant", `${outcome(await review(none.uuid, as(owner, tenant.uuid)))} ${await statusOf(none.uuid)}`, "404 NOT_FOUND PENDING");
        check("no token", (await review(own.uuid, {})).status, 401);
        const member = await user("Member");
        await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: member.uuid, slug: `member-${runId}`, role: "STAFF" } });
        check("a plain member", (await review(own.uuid, as(member, tenant.uuid))).status, 403);
        check("its own tenant", `${(await review(own.uuid, as(owner, tenant.uuid))).status} ${await statusOf(own.uuid)}`, "200 FALSE_POSITIVE");
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-auth-tokens failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
