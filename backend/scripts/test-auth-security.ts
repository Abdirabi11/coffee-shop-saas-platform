// LOCAL LOGIN, SESSION AND DEVICE SECURITY CHECKS
// Mounts the real auth and security routers in a throwaway Express app and
// calls them over HTTP. Every run creates fresh users.
//
// Covers: no login without an OTP, whatever device or user the client claims;
// session and device lists hold only the caller's rows; nobody revokes someone
// else's; revoking a device ends its sessions and refresh tokens; password
// change; 2FA guesses are limited per login; an OTP works once; auth bodies
// can't carry Prisma operators; nothing secret in the signup response.
//
//   npx tsx scripts/test-auth-security.ts
//
// Exits non-zero if any check fails. Local databases only. No SMS is sent.
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

// Rate limiters and 2FA temp tokens use Redis
const fakeUpstash = await useFakeUpstashIfUnreachable();

process.env.LOG_LEVEL ??= "fatal";
(globalThis as any).prisma ??= new PrismaClient({ log: [] });

const { default: express } = await import("express");
const { default: cookieParser } = await import("cookie-parser");
const { default: bcrypt } = await import("bcrypt");
const { authenticator } = await import("@otplib/preset-default");
const { default: prisma } = await import("../src/config/prisma.ts");
const { SMSService } = await import("../src/services/notification/Sms.service.ts");
const { default: authRoutes } = await import("../src/routes/auth/auth.routes.ts");
const { default: securityRoutes } = await import("../src/routes/auth/security.routes.ts");

// Captures the codes instead of sending them
const smsCodes = new Map<string, string>();
SMSService.send = async ({ to, message }) => {
    const code = message.match(/\b(\d{6})\b/)?.[1];
    if (code) smsCodes.set(to, code);
    return { success: true };
};

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const newPhone = () => `+1888${crypto.randomInt(10_000_000, 99_999_999)}`;

async function user(name: string, data: { passwordHash?: string; lockedUntil?: Date } = {}) {
    return prisma.user.create({
        data: { phoneNumber: newPhone(), firstName: name, lastName: "AUTH", globalRole: "CUSTOMER", isVerified: true, ...data },
    });
}

type Reply = { status: number; body: any; refreshToken?: string };
type Options = { token?: string; device?: string; headers?: Record<string, string>; ip?: string };

// Each call comes from its own address unless `ip` is given, so the per-IP
// limiters only matter where a check is about them
const randomIp = () => `10.${crypto.randomInt(256)}.${crypto.randomInt(256)}.${crypto.randomInt(1, 255)}`;

let base = "";
async function call(method: "GET" | "POST", path: string, body?: unknown, opts: Options = {}): Promise<Reply> {
    const res = await fetch(`${base}${path}`, {
        method,
        headers: {
            "content-type": "application/json",
            "x-forwarded-for": opts.ip ?? randomIp(),
            ...(opts.token && { authorization: `Bearer ${opts.token}` }),
            // As ARCHITECTURE.md has clients do: one id for both headers
            ...(opts.device && { "x-device-id": opts.device, "x-fingerprint": opts.device }),
            ...opts.headers,
        },
        ...(method === "POST" && { body: JSON.stringify(body ?? {}) }),
    });
    const cookie = res.headers.getSetCookie().find((c) => c.startsWith("refreshToken="));
    return {
        status: res.status,
        body: await res.json().catch(() => null),
        refreshToken: cookie ? decodeURIComponent(cookie.split(";")[0].slice("refreshToken=".length)) : undefined,
    };
}
const post = (path: string, body?: unknown, opts?: Options) => call("POST", path, body, opts);
const get = (path: string, opts?: Options) => call("GET", path, undefined, opts);

async function requestOtp(phoneNumber: string, opts?: Options) {
    const res = await post("/auth/login/request-otp", { phoneNumber }, opts);
    return { res, attemptUuid: res.body?.attemptUuid as string, code: smsCodes.get(phoneNumber)! };
}

// Two refresh JWTs signed for one user in the same second are identical and
// break RefreshToken.token's unique constraint, so wait for the next second
const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1001 - (Date.now() % 1000)));

async function login(who: { phoneNumber: string }, opts?: Options) {
    await nextSecond();
    const { attemptUuid, code } = await requestOtp(who.phoneNumber, opts);
    const res = await post("/auth/login/verify", { attemptUuid, code }, opts);
    if (res.status !== 200) throw new Error(`login failed: ${res.status} ${JSON.stringify(res.body)}`);
    return { res, accessToken: res.body.accessToken as string, refreshToken: res.refreshToken! };
}

const sameSet = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
const uuids = (res: Reply): string[] => (res.body?.data ?? []).map((row: any) => row.uuid);
const errorCode = (res: Reply) => res.body?.error?.code ?? res.body?.error;

async function main() {
    const dbHost = new URL(process.env.DATABASE_URL ?? "postgresql://unset").hostname.replace(/^\[|\]$/g, "");
    if (!["localhost", "127.0.0.1", "::1"].includes(dbHost)) {
        throw new Error(`Refusing to run against non-local database host "${dbHost}"`);
    }

    const app = express();
    app.set("trust proxy", 1);
    app.use(express.json());
    app.use(cookieParser());
    app.use("/api", authRoutes);
    app.use("/api", securityRoutes);
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve) => server.once("listening", resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

    try {
        const a = await user("Ayan");
        const b = await user("Bilan");
        const deviceA = `device-a-${runId}`;
        const deviceA2 = `device-a2-${runId}`;
        const deviceB = `device-b-${runId}`;

        console.log("\nLogin needs an OTP");
        const bypass = await post("/auth/login/verify", { trustedDevice: true, userUuid: a.uuid });
        check("trustedDevice + userUuid", bypass.status, 400);
        check("  ...error", errorCode(bypass), "ATTEMPT_AND_CODE_REQUIRED");
        check("  ...no access token", bypass.body?.accessToken === undefined, true);
        check("  ...no refresh cookie", bypass.refreshToken === undefined, true);
        check("  ...no session created", await prisma.session.count({ where: { userUuid: a.uuid } }), 0);
        check("code without attemptUuid", errorCode(await post("/auth/login/verify", { code: "123456" })), "ATTEMPT_AND_CODE_REQUIRED");
        check("attemptUuid without code", errorCode(await post("/auth/login/verify", { attemptUuid: crypto.randomUUID() })), "ATTEMPT_AND_CODE_REQUIRED");
        check("unknown attempt", errorCode(await post("/auth/login/verify", { attemptUuid: crypto.randomUUID(), code: "123456" })), "INVALID_ATTEMPT");

        // Rows the old code trusted: a real fingerprint, and signup's "unknown"
        const trusted = (userUuid: string, deviceFingerprint: string, deviceId: string) => prisma.trustedDevice.create({
            data: { userUuid, deviceFingerprint, deviceId, deviceType: "UNKNOWN", ipAddress: "10.0.0.1", trusted: true, trustedAt: new Date() },
        });
        const c = await user("Cawo");
        await trusted(c.uuid, "unknown", "unknown");
        await trusted(c.uuid, `trusted-${runId}`, "unknown");
        for (const fingerprint of ["unknown", `trusted-${runId}`]) {
            const { res } = await requestOtp(c.phoneNumber, { headers: { "x-fingerprint": fingerprint } });
            const label = fingerprint === "unknown" ? 'fingerprint "unknown"' : "previously trusted fingerprint";
            check(`request-otp with ${label}`, res.status, 200);
            check("  ...no skipOtp or userUuid", "skipOtp" in res.body || "userUuid" in res.body, false);
            check("  ...an OTP attempt instead", typeof res.body.attemptUuid, "string");
        }

        const locked = await user("Locked");
        const lockedOtp = await requestOtp(locked.phoneNumber);
        await prisma.user.update({ where: { uuid: locked.uuid }, data: { lockedUntil: new Date(Date.now() + 60_000) } });
        const lockedLogin = await post("/auth/login/verify", { attemptUuid: lockedOtp.attemptUuid, code: lockedOtp.code });
        check("account locked after the OTP was sent", `${lockedLogin.status} ${errorCode(lockedLogin)}`, "403 ACCOUNT_LOCKED");

        console.log("\nAn OTP works once");
        const raced = await requestOtp(c.phoneNumber);
        const race = await Promise.all([1, 2].map(() => post("/auth/login/verify", { attemptUuid: raced.attemptUuid, code: raced.code })));
        check("two parallel verifies, successes", race.filter((r) => r.status === 200).length, 1);
        check("  ...the other", errorCode(race.find((r) => r.status !== 200) ?? race[0]), "INVALID_ATTEMPT");
        check("  ...sessions created", await prisma.session.count({ where: { userUuid: c.uuid } }), 1);

        const oneIp = randomIp();
        const guesses: number[] = [];
        for (let i = 0; i < 61; i++) {
            const res = await post("/auth/login/verify", { attemptUuid: crypto.randomUUID(), code: "123456", phoneNumber: newPhone() }, { ip: oneIp });
            guesses.push(res.status);
        }
        check("changing phoneNumber doesn't reset the per-IP limit", `${guesses.slice(0, 60).every((s) => s === 400)} ${guesses[60]}`, "true 429");

        console.log("\nLists hold only the caller's rows");
        const loginA = await login(a, { device: deviceA });
        const loginA2 = await login(a, { device: deviceA2 });
        const loginB = await login(b, { device: deviceB });
        for (const [name, who, token] of [["A", a, loginA.accessToken], ["B", b, loginB.accessToken]] as const) {
            const own = {
                sessions: (await prisma.session.findMany({ where: { userUuid: who.uuid, status: "ACTIVE" } })).map((s) => s.uuid),
                devices: (await prisma.trustedDevice.findMany({ where: { userUuid: who.uuid, isActive: true } })).map((d) => d.uuid),
            };
            const sessions = await get("/auth/sessions", { token });
            const devices = await get("/security/devices", { token });
            check(`${name}'s session list is exactly ${name}'s ${own.sessions.length}`, sessions.status === 200 && sameSet(uuids(sessions), own.sessions), true);
            check(`${name}'s device list is exactly ${name}'s ${own.devices.length}`, devices.status === 200 && sameSet(uuids(devices), own.devices), true);
        }
        const status = await get("/security/devices/status", { token: loginA.accessToken, device: deviceB });
        check("A asking about B's fingerprint", status.body?.data?.trusted, false);
        check("sessions without a token", (await get("/auth/sessions")).status, 401);
        check("devices without a token", (await get("/security/devices")).status, 401);
        check("device revoke without a token", (await post(`/security/devices/${crypto.randomUUID()}/revoke`)).status, 401);

        console.log("\nNobody revokes someone else's");
        const sessionB = await prisma.session.findFirstOrThrow({ where: { userUuid: b.uuid, status: "ACTIVE" } });
        const deviceRowB = await prisma.trustedDevice.findFirstOrThrow({ where: { userUuid: b.uuid } });
        check("A revokes B's session", (await post(`/auth/sessions/${sessionB.uuid}/revoke`, {}, { token: loginA.accessToken })).status, 404);
        check("  ...B's session", (await prisma.session.findUniqueOrThrow({ where: { uuid: sessionB.uuid } })).status, "ACTIVE");
        const foreign = await post(`/security/devices/${deviceRowB.uuid}/revoke`, {}, { token: loginA.accessToken });
        check("A revokes B's device", `${foreign.status} ${errorCode(foreign)}`, "404 DEVICE_NOT_FOUND");
        const deviceRowBAfter = await prisma.trustedDevice.findUniqueOrThrow({ where: { uuid: deviceRowB.uuid } });
        check("  ...B's device still active", deviceRowBAfter.isActive && deviceRowBAfter.trusted, true);
        check("  ...B's session", (await prisma.session.findUniqueOrThrow({ where: { uuid: sessionB.uuid } })).status, "ACTIVE");

        console.log("\nRevoking a device ends it");
        const deviceRowA = await prisma.trustedDevice.findFirstOrThrow({ where: { userUuid: a.uuid, deviceFingerprint: deviceA } });
        const revoke = await post(`/security/devices/${deviceRowA.uuid}/revoke`, {}, { token: loginA2.accessToken });
        check("A revokes own device", revoke.status, 200);
        check("  ...its sessions", await prisma.session.count({ where: { userUuid: a.uuid, deviceFingerprint: deviceA, status: "ACTIVE" } }), 0);
        check("  ...its refresh tokens", await prisma.refreshToken.count({ where: { userUuid: a.uuid, deviceFingerprint: deviceA, status: "ACTIVE" } }), 0);
        check("  ...gone from the list", uuids(await get("/security/devices", { token: loginA2.accessToken })).includes(deviceRowA.uuid), false);
        const deadRotate = await post("/auth/token/rotate", { refreshToken: loginA.refreshToken }, { device: deviceA });
        check("  ...its refresh token no longer rotates", deadRotate.status !== 200 && deadRotate.body?.accessToken === undefined, true);
        await nextSecond();
        const liveRotate = await post("/auth/token/rotate", { refreshToken: loginA2.refreshToken }, { device: deviceA2 });
        check("  ...A's other device still rotates", liveRotate.status, 200);
        const again = await login(a, { device: deviceA });
        check("  ...signing in there again lists it again", uuids(await get("/security/devices", { token: again.accessToken })).includes(deviceRowA.uuid), true);

        // Devices the old code stored without a real identifier
        const d = await user("Deeqa");
        const anonLogin = await login(d);
        check("login without a fingerprint stores no device", await prisma.trustedDevice.count({ where: { userUuid: d.uuid } }), 0);
        const anon = await trusted(d.uuid, "unknown", "unknown");
        const anonRevoke = await post(`/security/devices/${anon.uuid}/revoke`, {}, { token: anonLogin.accessToken });
        check("revoking an unidentifiable device", `${anonRevoke.status} sessionsMatched=${anonRevoke.body?.data?.sessionsMatched}`, "200 sessionsMatched=false");
        check("  ...device row inactive", (await prisma.trustedDevice.findUniqueOrThrow({ where: { uuid: anon.uuid } })).isActive, false);
        check("  ...sessions left alone", await prisma.session.count({ where: { userUuid: d.uuid, status: "ACTIVE" } }), 1);
        const idOnly = `id-only-${runId}`;
        await login(d, { headers: { "x-device-id": idOnly } });
        const idOnlyRow = await prisma.trustedDevice.update({ where: { uuid: anon.uuid }, data: { deviceId: idOnly, isActive: true, trusted: true } });
        check('revoking a device with fingerprint "unknown"', (await post(`/security/devices/${idOnlyRow.uuid}/revoke`, {}, { token: anonLogin.accessToken })).status, 200);
        check("  ...ends the sessions with its device id", await prisma.session.count({ where: { userUuid: d.uuid, deviceId: idOnly, status: "ACTIVE" } }), 0);
        check("  ...and only those", await prisma.session.count({ where: { userUuid: d.uuid, status: "ACTIVE" } }), 1);

        console.log("\nPassword change");
        const p = await user("Paasaway", { passwordHash: await bcrypt.hash("Old-Brew-42", 4) });
        const loginP = await login(p);
        const change = (body: object, token = loginP.accessToken) => post("/auth/password/change", body, { token });
        check("no token", (await post("/auth/password/change", { currentPassword: "Old-Brew-42", newPassword: "New-Brew-43" })).status, 401);
        check("wrong current password", errorCode(await change({ currentPassword: "nope", newPassword: "New-Brew-43" })), "INVALID_CURRENT_PASSWORD");
        check("short new password", (await change({ currentPassword: "Old-Brew-42", newPassword: "short" })).status, 400);
        const changed = await change({ currentPassword: "Old-Brew-42", newPassword: "New-Brew-43" });
        check("correct current password", changed.status, 200);
        check("  ...old access token", (await get("/auth/me", { token: loginP.accessToken })).status, 401);
        check("  ...new access token", (await get("/auth/me", { token: changed.body?.accessToken })).status, 200);
        const passwordHash = (await prisma.user.findUniqueOrThrow({ where: { uuid: p.uuid } })).passwordHash!;
        check("  ...new password stored", await bcrypt.compare("New-Brew-43", passwordHash), true);

        console.log("\nSecond factor");
        const f = await user("Faadumo");
        const secret = authenticator.generateSecret();
        await prisma.admin2FA.create({ data: { userUuid: f.uuid, secret, enabled: true, verified: true } });
        const startLogin = async () => {
            const { attemptUuid, code } = await requestOtp(f.phoneNumber);
            return post("/auth/login/verify", { attemptUuid, code });
        };
        const wrongCode = () => (authenticator.check("000000", secret) ? "111111" : "000000");
        const first = await startLogin();
        const tempToken: string = first.body?.tempToken;
        check("OTP login asks for the second factor", first.body?.requires2FA === true && first.body?.accessToken === undefined, true);
        check("  ...temp token is 32 random bytes", /^[0-9a-f]{64}$/.test(tempToken), true);
        const wrong: number[] = [];
        for (let i = 0; i < 5; i++) {
            wrong.push((await post("/auth/login/2fa", { tempToken, code: wrongCode(), phoneNumber: newPhone() })).status);
        }
        check("five wrong codes from five addresses", wrong.join(), "401,401,401,401,401");
        const tooLate = await post("/auth/login/2fa", { tempToken, code: authenticator.generate(secret) });
        check("  ...then the right code", `${tooLate.status} ${errorCode(tooLate)}`, "401 INVALID_TEMP_TOKEN");
        const second: string = (await startLogin()).body?.tempToken;
        const pair = await Promise.all([1, 2].map(() => post("/auth/login/2fa", { tempToken: second, code: authenticator.generate(secret) })));
        check("fresh login, right code sent twice in parallel, successes", pair.filter((r) => r.status === 200).length, 1);

        console.log("\nBodies are plain values");
        const operator = { contains: "" };
        const cases: [string, object][] = [
            ["/auth/signup/request-otp", { phoneNumber: operator }],
            ["/auth/signup/verify", { phoneNumber: operator, code: "123456" }],
            ["/auth/login/request-otp", { phoneNumber: operator }],
            ["/auth/login/verify", { attemptUuid: operator, code: "123456" }],
            ["/auth/login/password", { phoneNumber: operator, password: "x" }],
            ["/auth/login/password", { email: operator, password: "x" }],
            ["/auth/login/2fa", { tempToken: operator, code: "123456" }],
        ];
        for (const [path, body] of cases) {
            const res = await post(path, body);
            check(`object in ${path}`, `${res.status} ${errorCode(res)}`, "400 VALIDATION_ERROR");
        }
        check("object in /auth/password/change", (await post("/auth/password/change", { currentPassword: operator, newPassword: "New-Brew-44" }, { token: changed.body?.accessToken })).status, 400);
        check("password login without a phone number or email", (await post("/auth/login/password", { password: "x" })).status, 400);

        console.log("\nSignup");
        const phoneNumber = newPhone();
        check("request-otp", (await post("/auth/signup/request-otp", { phoneNumber })).status, 200);
        const signup = await post("/auth/signup/verify", { phoneNumber, code: smsCodes.get(phoneNumber), firstName: "Sahra", lastName: "Nur" });
        check("verify", signup.status, 201);
        check("  ...user fields", Object.keys(signup.body?.user ?? {}).sort().join(), "email,name,phoneNumber,role,uuid");
        check("  ...name kept", signup.body?.user?.name, "Sahra Nur");
        check("  ...no device stored without a fingerprint", await prisma.trustedDevice.count({ where: { user: { phoneNumber } } }), 0);
    } finally {
        server.close();
    }

    console.log(`\n${failures === 0 ? "ALL CHECKS PASSED" : `${failures} CHECK(S) FAILED`}`);
    if (failures > 0) process.exitCode = 1;
}

main()
    .catch((error) => {
        console.error(`test-auth-security failed: ${error.stack ?? error.message}`);
        process.exitCode = 1;
    })
    .finally(async () => {
        fakeUpstash?.close();
        await prisma.$disconnect();
    });
