// LOCAL STAFF ADMIN CHECKS: what a manager's staff screens stand on
// The server's clock runs in Istanbul and the store in New York, so neither
// the server's day nor UTC's is the store's. Over HTTP:
//
//   1. Staff reads - whether there is a PIN (never the PIN or its hash), the
//      drawer flags, and no stale list after hiring, adding, removing, a role
//      change, a PIN reset or termination; a taken phone number is a 409.
//   2. Roles and pay - a role is changed in place, within the hierarchy; pay
//      is set and seen by the owner and tenant admins only.
//   3. Shifts - days and coverage on the store's clock, on both days the
//      clocks change; back-to-back shifts are fine, overlapping ones a 409.
//   4. Hours to approve - listed per store without pay or coordinates; a
//      missed clock-out approved in the inbox approves the hours.
//   Each new endpoint: 401 / 403 / 404 for no token, a cashier, another tenant.
//
//   pnpm tsx scripts/test-staff-admin.ts
//
// Each run creates its own tenants. Exits non-zero if any check fails. Local
// databases only.
process.env.TZ = "Europe/Istanbul";
import "dotenv/config";
import crypto from "node:crypto";
import type { AddressInfo } from "node:net";
import { PrismaClient, type StoreRole, type TenantRole, type User } from "@prisma/client";
import { useFakeUpstashIfUnreachable } from "./lib/fake-upstash.ts";

const fakeUpstash = await useFakeUpstashIfUnreachable();
process.env.LOG_LEVEL ??= "fatal";
Object.assign(globalThis, { prisma: new PrismaClient({ log: [] }) });

const { default: express } = await import("express");
const { default: prisma } = await import("../src/config/prisma.ts");
const { signAccessToken } = await import("../src/utils/jwt.ts");
const { errorEnvelope } = await import("../src/middlewares/errorEnvelope.middleware.ts");
const { errorHandler } = await import("../src/middlewares/errorHandler.middleware.ts");
const { default: staffRoutes } = await import("../src/routes/staff/staff.routes.ts");
const { default: tenantRoutes } = await import("../src/routes/tenant/tenant.routes.ts");
const { SubscriptionService } = await import("../src/services/billing/Subscription.service.ts");

let failures = 0;
function check(label: string, actual: unknown, expected: unknown) {
    const ok = actual === expected;
    if (!ok) failures++;
    console.log(`  ${ok ? "PASS" : "FAIL"}  ${label}: ${actual}${ok ? "" : ` (expected ${expected})`}`);
}

const runId = `${Date.now()}-${crypto.randomBytes(2).toString("hex")}`;
const TZ = "America/New_York";
const phone = () => `+1558${crypto.randomInt(10_000_000, 99_999_999)}`;

type Who = { user: User; tenantUuid: string };
const person = (name: string) => prisma.user.create({ data: { phoneNumber: phone(), firstName: name, lastName: "Staff" } });

async function business(label: string) {
    const owner = await person(`Owner${label}`);
    const tenant = await prisma.tenant.create({
        data: { name: `Staff ${label} ${runId}`, slug: `staff-${label}-${runId}`, email: `staff-${label}-${runId}@example.test`, ownerUuid: owner.uuid },
    });
    await prisma.tenantUser.create({ data: { tenantUuid: tenant.uuid, userUuid: owner.uuid, role: "TENANT_ADMIN", slug: `staff-${label}-owner-${runId}` } });
    const plan = await prisma.plan.create({ data: { name: `Staff ${label} ${runId}`, slug: `staff-${label}-${runId}`, isPublic: false } });
    await prisma.planVersion.create({ data: { planUuid: plan.uuid, version: 1, priceMonthly: 0, features: {} } });
    await prisma.planPrice.create({ data: { planUuid: plan.uuid, interval: "MONTHLY", amount: 0 } });
    await SubscriptionService.createSubscription({ tenantUuid: tenant.uuid, planUuid: plan.uuid, interval: "MONTHLY" });
    const store = (name: string) => prisma.store.create({
        data: { tenantUuid: tenant.uuid, name: `Staff ${name}`, slug: `staff-${label}-${name}-${runId}`, city: "New York", timezone: TZ },
    });
    return { tenant, owner: { user: owner, tenantUuid: tenant.uuid }, store1: await store("one"), store2: await store("two") };
}

async function join(tenantUuid: string, name: string, storeUuid?: string, storeRole?: StoreRole, role: TenantRole = "STAFF"): Promise<Who> {
    const user = await person(name);
    const member = await prisma.tenantUser.create({ data: { tenantUuid, userUuid: user.uuid, role, payRate: 1500, slug: `staff-${name}-${runId}` } });
    if (storeUuid) {
        await prisma.userStore.create({ data: { tenantUuid, userUuid: user.uuid, tenantUserUuid: member.uuid, storeUuid, role: storeRole } });
    }
    return { user, tenantUuid };
}

async function main() {
    const db = new URL(process.env.DATABASE_URL ?? "postgresql://unset");
    if (!["localhost", "127.0.0.1", "::1"].includes(db.hostname)) throw new Error(`Refusing non-local database "${db.hostname}"`);
    console.log(`Database ${db.hostname}${db.pathname}, server clock ${process.env.TZ}, store clock ${TZ}`);

    const a = await business("a");
    const b = await business("b");
    const t = a.tenant.uuid, s1 = a.store1.uuid, s2 = a.store2.uuid;
    const manager = await join(t, "Manager", s1, "MANAGER");
    const cashier = await join(t, "Cashier", s1, "CASHIER");
    const supervisor = await join(t, "Supervisor", s1, "SHIFT_SUPERVISOR");
    const storeManager = await join(t, "Storemanager", s1, "STORE_MANAGER");
    const storeAdmin = await join(t, "Storeadmin", s1, "ADMIN");
    const regional = await join(t, "Regional", undefined, undefined, "REGIONAL_MANAGER");

    const app = express();
    app.use(errorEnvelope);
    app.use(express.json());
    app.use("/api/staff", staffRoutes);
    app.use("/api/tenant", tenantRoutes);
    app.use(errorHandler);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;

    const call = async (who: Who | null, method: string, path: string, body?: object) => {
        const res = await fetch(base + path, {
            method,
            headers: {
                "Content-Type": "application/json",
                ...(who && {
                    Authorization: `Bearer ${signAccessToken({ userUuid: who.user.uuid, role: who.user.globalRole, tenantUuid: who.tenantUuid, tokenVersion: who.user.tokenVersion })}`,
                    "x-tenant-uuid": who.tenantUuid,
                }),
            },
            body: body && JSON.stringify(body),
        });
        const text = await res.text();
        const json = JSON.parse(text);
        return { ...json, status: res.status, text, outcome: json.error ? `${res.status} ${json.error.code}` : String(res.status) };
    };
    // What S12 asks of a new endpoint; `of` is another tenant's path
    const negatives = async (name: string, method: string, path: string, body?: object) => {
        check(`${name}: no token`, (await call(null, method, path, body)).status, 401);
        check(`${name}: a cashier`, (await call(cashier, method, path, body)).status, 403);
        check(`${name}: another tenant`, (await call(b.owner, method, path, body)).status, 404);
    };

    try {
        console.log("\n1. Staff reads");
        const list = async (query = "") => (await call(manager, "GET", `/staff/store/${s1}${query}`));
        const find = async (uuid: string, query = "") => (await list(query)).staff.find((m: { userUuid: string }) => m.userUuid === uuid);
        const flags = (m?: { role: string; canAccessPOS: boolean; canOpenDrawer: boolean; canCloseDrawer: boolean }) =>
            m ? `${m.role} ${m.canAccessPOS}/${m.canOpenDrawer}/${m.canCloseDrawer}` : "not listed";
        check("someone without a PIN", (await find(cashier.user.uuid)).hasPin, false);

        const newPhone = phone();
        const hire = { storeUuid: s1, storeUuids: [s1], firstName: "New", lastName: "Hire", phoneNumber: newPhone, pin: "482913" };
        const hired = await call(manager, "POST", "/staff", hire);
        const hireUuid = hired.user.uuid as string;
        check("hired", hired.outcome, "201");
        check("  ...listed at once, with a PIN", (await find(hireUuid))?.hasPin, true);
        check("  ...and the cashier's flags", flags(await find(hireUuid)), "CASHIER true/true/true");
        const shown = [await list(), await call(a.owner, "GET", `/staff/${hireUuid}`), await call(a.owner, "GET", "/tenant/staff")];
        check("no PIN or hash in any answer", shown.some(({ text }) => /pinHash|482913|\$2[aby]\$/.test(text)), false);
        check("the profile says so too", `${shown[1].profile.hasPin} ${flags(shown[1].profile.userStores[0])}`, "true CASHIER true/true/true");

        const again = await call(manager, "POST", "/staff", { ...hire, firstName: "Other" });
        check("the same phone number again", again.outcome, "409 PHONE_ALREADY_REGISTERED");
        check("  ...and nothing internal in the message", again.error.message, "This phone number is already registered");
        check("  ...nor half a person", await prisma.tenantUser.count({ where: { tenantUuid: t, user: { firstName: "Other" } } }), 0);
        check("edited to a taken number", (await call(a.owner, "PATCH", `/staff/${cashier.user.uuid}`, { storeUuid: s1, phoneNumber: newPhone })).outcome, "409 PHONE_ALREADY_REGISTERED");
        const noPhone = await call(manager, "POST", "/staff", { ...hire, phoneNumber: undefined });
        check("without a phone number", `${noPhone.outcome} ${noPhone.error.details?.[0]?.field}`, "400 VALIDATION_ERROR phoneNumber");
        check("a PIN with letters", (await call(manager, "POST", "/staff", { ...hire, pin: "12ab" })).outcome, "400 VALIDATION_ERROR");

        const resetPin = (who: Who | null, target: Who, newPin = "7531") => call(who, "POST", `/staff/${target.user.uuid}/reset-pin`, { storeUuid: s1, newPin });
        check("a PIN is set for the cashier", (await resetPin(supervisor, cashier)).outcome, "200");
        check("a PIN set later shows at once", (await find(cashier.user.uuid)).hasPin, true);
        check("  ...also by a manager", (await resetPin(manager, cashier)).outcome, "200");
        check("  ...a store admin", (await resetPin(storeAdmin, cashier)).outcome, "200");
        check("  ...a store manager", (await resetPin(storeManager, cashier)).outcome, "200");
        check("  ...and the owner", (await resetPin(a.owner, cashier)).outcome, "200");
        check("  ...who can set a manager's", (await resetPin(a.owner, manager)).outcome, "200");
        check("a manager can't set a store manager's", (await resetPin(manager, storeManager)).outcome, "403 TARGET_ROLE_TOO_HIGH");
        check("  ...the owner's", (await resetPin(manager, a.owner)).outcome, "403 TARGET_ROLE_TOO_HIGH");
        check("  ...nor, here, their own", (await resetPin(manager, manager)).outcome, "403 CANNOT_MODIFY_SELF");
        check("a supervisor can't set a manager's", (await resetPin(supervisor, manager)).outcome, "403 TARGET_ROLE_TOO_HIGH");
        await negatives("set a PIN", "POST", `/staff/${supervisor.user.uuid}/reset-pin`, { storeUuid: s1, newPin: "7531" });
        await call(manager, "DELETE", `/staff/${hireUuid}/store-access/${s1}`);
        check("removed: gone at once", flags(await find(hireUuid)), "not listed");
        check("  ...and inactive when asked for", (await find(hireUuid, "?includeInactive=true"))?.isActive, false);
        await call(manager, "POST", `/staff/${hireUuid}/store-access`, { storeUuid: s1, role: "CASHIER" });
        check("added back: listed at once", flags(await find(hireUuid)), "CASHIER true/true/true");

        console.log("\n2. Roles and pay");
        const access = (userUuid: string, storeUuid = s1) => `/staff/${userUuid}/store-access/${storeUuid}`;
        const setRole = (who: Who, role: string, userUuid = hireUuid, storeUuid = s1) => call(who, "PATCH", access(userUuid, storeUuid), { role });
        check("cashier to barista", flags((await setRole(manager, "BARISTA")).storeAccess), "BARISTA true/false/false");
        check("  ...listed at once", flags(await find(hireUuid)), "BARISTA true/false/false");
        await call(manager, "PATCH", `/staff/${hireUuid}`, { storeUuid: s1, canOpenDrawer: true });
        check("the same role again keeps flags set by hand", flags((await setRole(manager, "BARISTA")).storeAccess), "BARISTA true/true/false");
        check("a manager can't make a manager", (await setRole(manager, "MANAGER")).outcome, "403 ROLE_NOT_ASSIGNABLE");
        check("the owner can", flags((await setRole(a.owner, "MANAGER")).storeAccess), "MANAGER true/true/true");
        check("  ...whom a manager can't touch", (await setRole(manager, "CASHIER")).outcome, "403 TARGET_ROLE_TOO_HIGH");
        await setRole(a.owner, "CASHIER");
        check("nobody changes their own", (await setRole(manager, "CASHIER", manager.user.uuid)).outcome, "403 CANNOT_MODIFY_SELF");
        check("where they don't work", (await setRole(a.owner, "CASHIER", hireUuid, s2)).outcome, "404 STORE_ACCESS_NOT_FOUND");
        check("not a role", (await setRole(a.owner, "BOSS")).outcome, "400 VALIDATION_ERROR");
        await negatives("change a role", "PATCH", access(hireUuid), { role: "BARISTA" });

        const setPay = (who: Who, payRate: unknown, userUuid = hireUuid) => call(who, "PATCH", `/staff/${userUuid}`, { storeUuid: s1, payRate });
        const stored = async () => (await prisma.tenantUser.findFirstOrThrow({ where: { tenantUuid: t, userUuid: hireUuid } })).payRate;
        check("a manager sets pay", (await setPay(manager, 9900)).outcome, "403 PAY_RATE_NOT_ALLOWED");
        check("  ...nothing stored", await stored(), null);
        check("the owner does", `${(await setPay(a.owner, 1750)).outcome} ${await stored()}`, "200 1750");
        check("a tenant admin, for the owner", (await setPay(await join(t, "Admin", undefined, undefined, "TENANT_ADMIN"), 1, a.owner.user.uuid)).outcome, "403 TARGET_ROLE_TOO_HIGH");
        check("not in whole cents", (await setPay(a.owner, 17.5)).outcome, "400 VALIDATION_ERROR");
        const pay = async (who: Who) => (await call(who, "GET", "/tenant/staff")).data.find((m: { userUuid: string }) => m.userUuid === hireUuid).payRate;
        check("the owner sees it in the list", await pay(a.owner), 1750);
        check("a regional manager gets no list, so no pay", (await call(regional, "GET", "/tenant/staff")).status, 403);

        console.log("\n3. Shifts");
        const shift = (start: string, end: string, userUuid = hireUuid) =>
            call(manager, "POST", "/staff/shifts", { storeUuid: s1, userUuid, scheduledStart: start, scheduledEnd: end });
        const day = async (date: string) => (await call(manager, "GET", `/staff/shifts/store/${s1}?date=${date}`)).shifts
            .map((s: { scheduledStart: string }) => s.scheduledStart.slice(5, 16)).join(" ");
        // 8 March 2026: 05:00Z to 04:00Z, 23 hours
        const early = await shift("2026-03-08T05:00:00Z", "2026-03-08T12:00:00Z"); // 00:00 to 08:00
        const morning = await shift("2026-03-08T12:00:00Z", "2026-03-08T16:00:00Z"); // 08:00 to 12:00
        check("back to back is no conflict", `${early.outcome} ${morning.outcome}`, "201 201");
        await shift("2026-03-08T17:00:00Z", "2026-03-08T20:00:00Z"); // 13:00
        await shift("2026-03-09T01:00:00Z", "2026-03-09T03:00:00Z"); // 21:00
        await shift("2026-03-09T03:30:00Z", "2026-03-09T04:00:00Z"); // 23:30
        await shift("2026-03-09T04:00:00Z", "2026-03-09T05:00:00Z"); // 00:00 the next day
        check("the 23-hour day, in full", await day("2026-03-08"), "03-08T05:00 03-08T12:00 03-08T17:00 03-09T01:00 03-09T03:30");
        check("the next day starts at its midnight", await day("2026-03-09"), "03-09T04:00");
        const coverage = (await call(manager, "GET", `/staff/shifts/coverage/${s1}?date=2026-03-08`)).coverage;
        check("coverage on the store's clock", ["morning", "afternoon", "evening"].map((part) => coverage[part].length).join("/"), "2/1/2");
        // 1 November 2026: 04:00Z to 05:00Z, 25 hours
        await shift("2026-11-01T04:00:00Z", "2026-11-01T05:00:00Z");
        await shift("2026-11-02T04:30:00Z", "2026-11-02T05:00:00Z"); // 23:30
        check("the 25-hour day, in full", await day("2026-11-01"), "11-01T04:00 11-02T04:30");

        check("overlapping", (await shift("2026-03-08T15:59:00Z", "2026-03-08T16:30:00Z")).outcome, "409 SHIFT_CONFLICT");
        check("around another", (await shift("2026-03-08T16:30:00Z", "2026-03-08T21:00:00Z")).outcome, "409 SHIFT_CONFLICT");
        const edit = (body: object) => call(manager, "PATCH", `/staff/shifts/${morning.shift.uuid}`, body);
        check("edited into another", (await edit({ scheduledEnd: "2026-03-08T17:01:00Z" })).outcome, "409 SHIFT_CONFLICT");
        check("edited up to it", (await edit({ scheduledEnd: "2026-03-08T17:00:00Z" })).outcome, "200");
        check("edited to end before it starts", (await edit({ scheduledEnd: "2026-03-08T11:00:00Z" })).outcome, "400 VALIDATION_ERROR");
        check("made to end before it starts", (await shift("2026-03-20T12:00:00Z", "2026-03-20T11:00:00Z")).outcome, "400 VALIDATION_ERROR");
        await edit({ scheduledStart: "2026-03-10T12:00:00Z", scheduledEnd: "2026-03-10T16:00:00Z" });
        check("moved to another day: both days right at once", `${await day("2026-03-08")} | ${await day("2026-03-10")}`, "03-08T05:00 03-08T17:00 03-09T01:00 03-09T03:30 | 03-10T12:00");
        check("for someone who doesn't work there", (await shift("2026-03-20T12:00:00Z", "2026-03-20T13:00:00Z", regional.user.uuid)).outcome, "409 STAFF_NO_STORE_ACCESS");
        check("not a day", (await call(manager, "GET", `/staff/shifts/store/${s1}?date=2026-02-30`)).outcome, "400 VALIDATION_ERROR");

        console.log("\n4. Hours to approve");
        const entry = (userUuid: string, storeUuid: string, at: string, extra: object = {}) => prisma.timeEntry.create({
            data: {
                tenantUuid: t, storeUuid, userUuid, clockInAt: new Date(at), clockOutAt: new Date(Date.parse(at) + 8 * 3_600_000), clockInDevice: "test", clockInLat: 40.5,
                hoursWorked: 7.5, breakMinutes: 30, payRate: 1750, totalPay: 13_125, requiresApproval: true, approvalReason: "Auto-clocked out after 12 hours", ...extra,
            },
        });
        const missed = await entry(hireUuid, s1, "2026-02-02T14:00:00Z", { breakEntries: { create: { breakStart: new Date("2026-02-02T17:00:00Z"), breakEnd: new Date("2026-02-02T17:30:00Z") } } });
        const offline = await entry(cashier.user.uuid, s1, "2026-02-01T14:00:00Z", { syncedAt: new Date("2026-02-02T09:00:00Z"), approvalReason: "Recorded offline" });
        const own = await entry(manager.user.uuid, s1, "2026-02-03T14:00:00Z");
        await entry(hireUuid, s2, "2026-02-04T14:00:00Z");
        await entry(hireUuid, s1, "2026-02-05T14:00:00Z", { requiresApproval: false });
        const PENDING = `/staff/time-entry/pending/${s1}`;
        const pending = async () => call(manager, "GET", PENDING);
        const first = await pending();
        const waiting = async () => (await pending()).entries.map((e: { uuid: string }) => e.uuid).join();
        check("this store's, oldest first", await waiting(), [offline.uuid, missed.uuid, own.uuid].join());
        check("  ...with the total, also when cut short", await call(manager, "GET", `${PENDING}?limit=1`).then((r) => `${r.entries.length} of ${r.total}`), "1 of 3");
        check("  ...breaks, name and the offline mark", `${first.entries[1].breakEntries.length} ${first.entries[1].user.firstName} ${!!first.entries[0].syncedAt} ${first.entries[1].syncedAt}`, "1 New true null");
        check("  ...without pay or coordinates", /payRate|totalPay|Lat|Lng/.test(first.text), false);
        await negatives("list the hours", "GET", PENDING);

        const request = (requestedBy: string, requestData: object) => prisma.staffApprovalRequest.create({
            data: { tenantUuid: t, storeUuid: s1, requestedBy, approvalType: "MISSED_CLOCK_OUT", requestData: requestData as never },
        });
        const respond = (who: Who, uuid: string, action: string) => call(who, "POST", `/staff/approvals/${uuid}/${action}`, {});
        const hours = async (uuid: string) => {
            const e = await prisma.timeEntry.findUniqueOrThrow({ where: { uuid } });
            return `${e.requiresApproval ? "waiting" : "approved"} by ${e.approvedBy === manager.user.uuid ? "the manager" : e.approvedBy}`;
        };
        const INBOX = `/staff/approvals/pending/${s1}`;
        const waitingFor = await request(hireUuid, { offlineTimestamp: "2026-02-02T22:00:00Z" });
        for (const [role, who] of Object.entries({ supervisor, manager, "store manager": storeManager, "store admin": storeAdmin, owner: a.owner })) {
            const inbox = await call(who, "GET", INBOX);
            check(`the inbox, for the ${role}`, `${inbox.outcome} ${inbox.requests?.some((r: { uuid: string }) => r.uuid === waitingFor.uuid)}`, "200 true");
        }
        await negatives("open the inbox", "GET", INBOX);
        const turnedDown = await request(hireUuid, { timeEntryUuid: missed.uuid });
        check("rejecting a missed clock-out", `${(await respond(manager, turnedDown.uuid, "reject")).outcome} ${await hours(missed.uuid)}`, "200 waiting by null");
        const accepted = await request(hireUuid, { timeEntryUuid: missed.uuid });
        check("approving it approves the hours", `${(await respond(manager, accepted.uuid, "approve")).outcome} ${await hours(missed.uuid)}`, "200 approved by the manager");
        check("  ...which leave the list", await waiting(), [offline.uuid, own.uuid].join());
        check("their own request", (await respond(manager, (await request(manager.user.uuid, { timeEntryUuid: own.uuid })).uuid, "approve")).outcome, "403 APPROVAL_SELF");
        const ownHours = await request(cashier.user.uuid, { timeEntryUuid: own.uuid });
        const refused = await respond(manager, ownHours.uuid, "approve");
        check("their own hours, in someone else's request", refused.outcome, "403 TIME_ENTRY_SELF_APPROVE");
        check("  ...leaves both waiting", `${(await prisma.staffApprovalRequest.findUniqueOrThrow({ where: { uuid: ownHours.uuid } })).status} ${await hours(own.uuid)}`, "PENDING waiting by null");
        check("an offline clock-out without an entry is only acknowledged", (await respond(manager, (await request(hireUuid, { offlineTimestamp: "2026-02-02T22:00:00Z" })).uuid, "approve")).outcome, "200");

        console.log("\n5. Termination");
        const ended = await call(a.owner, "POST", `/staff/${hireUuid}/terminate`, { storeUuid: s1, reason: "Moved away" });
        check("terminated: off the list at once", `${ended.outcome} ${flags(await find(hireUuid))}`, "200 not listed");
        check("  ...one assignment ended", ended.revoked?.storeAssignmentsRevoked, 1);
    } finally {
        server.close();
        await prisma.$disconnect();
        fakeUpstash?.close();
    }
    console.log(failures ? `\n${failures} FAILED` : "\nAll checks passed");
}

await main().catch((error) => { failures++; console.error(error); });
process.exit(failures ? 1 : 0);
