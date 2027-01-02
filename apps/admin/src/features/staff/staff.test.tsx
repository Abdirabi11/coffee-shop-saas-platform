// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { account, type Answer, failed, hasSession, heading, ME, member, open, press, ROTATE } from "@/test/open-app";
import { canChangeAt, canChangeEverywhere, type Person, rolesToGive } from "./ranks";

const ok = (body: object): Answer => ({ body: { success: true, ...body } });
// Stores are UUIDs here: what is sent is checked before it goes out
const N = "00000000-0000-4000-8000-00000000000a", S = "00000000-0000-4000-8000-00000000000b";
const as = (role: string, extra: object = {}, stores = [{ uuid: N, name: "North", role, timezone: "America/New_York" }]) =>
    ({ [ROTATE]: hasSession, [ME]: account([{ ...member("Bean"), stores, ...extra }]) });
const owner = as("ADMIN", { isOwner: true, role: "TENANT_ADMIN" }, [N, S].map((uuid, i) => ({ uuid, name: ["North", "South"][i]!, role: "ADMIN", timezone: "America/New_York" })));

const till = { canAccessPOS: true, canOpenDrawer: true, canCloseDrawer: true };
const person = (userUuid: string, firstName: string, role: string, extra: object = {}) =>
    ({ ...till, userUuid, firstName, lastName: "Lee", phoneNumber: "+12025550100", email: null, role, isActive: true, employmentStatus: "ACTIVE", hasPin: true, ...extra });
const list = (store: string, ...staff: object[]) => ({ [`/api/staff/store/${store}?includeInactive=false`]: ok({ staff }) });
const clocked = (store: string, ...entries: object[]) => ({ [`/api/staff/time-entry/active/${store}`]: ok({ entries }) });
const profile = (extra: object = {}, role = "CASHIER", tenantUser: object = {}) => ok({ profile: {
    uuid: "u2", firstName: "Cy", lastName: "Lee", email: null, phoneNumber: "+12025550100", employmentStatus: "ACTIVE", hireDate: null, hasPin: true,
    tenantUsers: [{ role: "STAFF", ...tenantUser }], userStores: [{ ...till, role, isPrimary: true, store: { uuid: N, name: "North" } }], ...extra,
} });
const INVITATIONS = "/api/tenant/staff/invitations", CY = "/api/staff/u2", AT_NORTH = `/s/${N}/staff`;
const rows = async () => (await screen.findAllByRole("row")).slice(1).map((row) => within(row).getAllByRole("cell").map(({ textContent }) => textContent).join(" | "));

describe("who may change whom", () => {
    const me = (role: string, extra: object = {}) => ({ ...member("Bean"), stores: [{ uuid: N, name: "North", role, timezone: "UTC" }], ...extra }) as Parameters<typeof rolesToGive>[0];
    const them = (role: string, tenantRole = "STAFF", ...others: string[]) =>
        ({ uuid: "u2", member: { role: tenantRole }, stores: [[N, role], ...others.map((other) => [S, other])].map(([uuid, r]) => ({ ...till, role: r, isPrimary: true, store: { uuid, name: "" } })) }) as Person;

    it("only roles below one's own are offered", () => {
        expect(rolesToGive(me("SHIFT_SUPERVISOR"), N)).toEqual(["CASHIER", "BARISTA", "KITCHEN_STAFF", "STAFF"]);
        expect(rolesToGive(me("MANAGER"), N)).toEqual(["SHIFT_SUPERVISOR", "CASHIER", "BARISTA", "KITCHEN_STAFF", "STAFF"]);
        expect(rolesToGive(me("ADMIN"), N)[0]).toBe("MANAGER");
        expect(rolesToGive(me("ADMIN", { isOwner: true }), N)[0]).toBe("ADMIN");
        expect(rolesToGive(me("MANAGER"), S)).toEqual([]);
        expect(rolesToGive(me("ADMIN"), N, "STORE_MANAGER")).toContain("STORE_MANAGER");
    });
    it("nobody changes themselves, an equal, or someone above them", () => {
        expect(canChangeAt(me("MANAGER"), "u1", them("CASHIER"), N)).toBe(true);
        expect(canChangeAt(me("MANAGER"), "u2", them("CASHIER"), N)).toBe(false);
        expect(canChangeAt(me("MANAGER"), "u1", them("STORE_MANAGER"), N)).toBe(false);
        expect(canChangeAt(me("ADMIN"), "u1", them("CASHIER", "TENANT_ADMIN"), N)).toBe(false);
        expect(canChangeAt(me("ADMIN"), "u1", them("A_NEW_ROLE"), N)).toBe(false);
    });
    it("what holds everywhere takes outranking them at every store", () => {
        expect(canChangeEverywhere(me("MANAGER"), "u1", them("CASHIER"))).toBe(true);
        expect(canChangeEverywhere(me("MANAGER"), "u1", them("CASHIER", "STAFF", "CASHIER"))).toBe(false);
        expect(canChangeEverywhere(me("ADMIN", { role: "TENANT_ADMIN" }), "u1", them("ADMIN", "TENANT_ADMIN"))).toBe(false);
        expect(canChangeEverywhere(me("ADMIN", { isOwner: true }), "u1", them("ADMIN", "TENANT_ADMIN"))).toBe(true);
    });
});

describe("the list", () => {
    it("has one row per person across the stores, and says who is on shift and who needs a PIN", async () => {
        open("/staff", {
            ...owner, [INVITATIONS]: ok({ data: [] }),
            "/api/tenant/staff": ok({ data: [{ uuid: "m1", userUuid: "u1", role: "TENANT_ADMIN", user: { name: "Ann", email: null, phoneNumber: "1" } }, { uuid: "m9", userUuid: "u9", role: "STAFF", user: { name: "A customer", email: null, phoneNumber: "2" } }] }),
            ...list(N, person("u2", "Cy", "CASHIER", { hasPin: false }), person("u3", "Bo", "BARISTA")), ...list(S, person("u2", "Cy", "SHIFT_SUPERVISOR", { hasPin: false })),
            ...clocked(N, { userUuid: "u3", clockInAt: "2027-01-01T14:30:00.000Z", payRate: 1500, breakEntries: [{ uuid: "b" }] }), ...clocked(S),
        });
        expect(await rows()).toEqual([
            expect.stringMatching(/^Bo Lee \| Barista at North \| Active \| On break, since .*9:30.* at North$/),
            "Cy Lee | Cashier at NorthShift supervisor at South | ActiveNeeds PIN | No",
        ]);
        expect(await screen.findByText("Ann: Business admin")).toBeTruthy();
        expect(screen.queryByText(/A customer/)).toBeNull();
    });
    it("a supervisor looks, without adding or inviting; another store isn't theirs to see", async () => {
        const { calls, router } = open(AT_NORTH, { ...as("SHIFT_SUPERVISOR"), ...list(N, person("u2", "Cy", "CASHIER")), ...clocked(N) });
        expect(await rows()).toEqual(["Cy Lee | Cashier | Active | No"]);
        expect(screen.queryByRole("link", { name: "Add someone" })).toBeNull();
        expect(screen.queryByRole("link", { name: "All staff" })).toBeNull();
        await router.navigate(`/s/${S}/staff`);
        expect(await screen.findByText(/You don't have access/)).toBeTruthy();
        await router.navigate("/staff");
        expect(await screen.findByText(/You don't have access/)).toBeTruthy();
        expect(calls.some(({ path }) => path.includes(S) || path.includes("/tenant/"))).toBe(false);
    });
    it("withdraws an invitation", async () => {
        const waiting = { uuid: "i1", email: "new@test.co", role: "STAFF", storeRole: "MANAGER", storeAccess: [N], status: "PENDING", expiresAt: "2020-01-01T00:00:00.000Z", createdAt: "2019-12-25T00:00:00.000Z" };
        const { type } = open(AT_NORTH, { ...owner, ...list(N), ...clocked(N), [INVITATIONS]: [ok({ data: [waiting, { ...waiting, uuid: "i2", email: "south@test.co", storeAccess: [S] }] }), ok({ data: [] })], [`${INVITATIONS}/i1`]: ok({}) });
        expect(await screen.findByText(/new@test.co, manager at North · expired/)).toBeTruthy();
        expect(screen.queryByText(/south@test.co/)).toBeNull();
        await type.click(press("Withdraw the invitation to new@test.co"));
        expect(await screen.findByText("None.")).toBeTruthy();
    });
});

describe("adding someone", () => {
    it("by email, with a role at the chosen stores", async () => {
        const { sent, type } = open("/staff/add", { ...owner, [INVITATIONS]: ok({ data: [] }), "/api/tenant/staff/invite": [failed(409, "USER_ALREADY_MEMBER"), ok({ data: { uuid: "i1", email: "mo@test.co", role: "STAFF", storeRole: "MANAGER", storeAccess: [S], status: "PENDING", expiresAt: "2027-01-08T00:00:00.000Z", createdAt: "2027-01-01T00:00:00.000Z" } })] });
        await heading("Add someone");
        await type.type(screen.getByLabelText("Email"), "mo@test.co");
        await type.selectOptions(screen.getByLabelText("Role"), "Manager");
        await type.click(press("Send invitation"));
        expect(await screen.findByText("Choose at least one store")).toBeTruthy();
        await type.click(screen.getByLabelText("South"));
        await type.click(press("Send invitation"));
        expect(await screen.findByText("Someone with this email already belongs to this business.")).toBeTruthy();
        await type.click(press("Send invitation"));
        expect(await screen.findByText(/open their page to set one/)).toBeTruthy();
        expect(sent("/api/tenant/staff/invite").at(-1)).toEqual({ email: "mo@test.co", role: "STAFF", storeUuids: [S], storeRole: "MANAGER" });
    });
    it("with a PIN, which is gone from the page and the cache once sent", async () => {
        const { api, sent, type } = open(`${AT_NORTH}/add`, { ...as("MANAGER"), "/api/staff": [failed(409, "PHONE_ALREADY_REGISTERED"), ok({ user: { uuid: "u5", firstName: "Di", lastName: "Oh" } })] });
        await type.type(await screen.findByLabelText("First name"), "Di");
        expect(screen.queryByText("Invite by email")).toBeNull();
        expect(screen.queryByLabelText(/Pay per hour/)).toBeNull();
        await type.type(screen.getByLabelText("Last name"), "Oh");
        await type.type(screen.getByLabelText("Phone number"), "+1 202 555 0123");
        const fill = async (pin: string, again: string) => {
            for (const [label, text] of [["PIN", pin], ["PIN again", again]] as const) {
                await type.clear(screen.getByLabelText(label));
                await type.type(screen.getByLabelText(label), text);
            }
            await type.click(press("Add"));
        };
        await fill("4826", "4827");
        expect(await screen.findByText("The two PINs aren't the same")).toBeTruthy();
        await fill("4826", "4826");
        expect(await screen.findByText(/can join by email invitation instead/)).toBeTruthy();
        expect(screen.getByLabelText<HTMLInputElement>("PIN").value + screen.getByLabelText<HTMLInputElement>("PIN again").value).toBe("");
        await fill("4826", "4826");
        expect(await screen.findByText(/Di Oh is added/)).toBeTruthy();
        expect(sent("/api/staff")).toHaveLength(2);
        expect(sent("/api/staff")[1]).toEqual({ storeUuid: N, storeUuids: [N], storeRoles: { [N]: "CASHIER" }, firstName: "Di", lastName: "Oh", phoneNumber: "+12025550123", pin: "4826" });
        expect(document.body.innerHTML).not.toContain("4826");
        expect(JSON.stringify([api.queries.getMutationCache().getAll(), api.queries.getQueryCache().getAll()].map((all) => all.map(({ state }) => state)))).not.toContain("4826");
    });
});

describe("one person", () => {
    const at = `${AT_NORTH}/u2`;
    it("changes the role, the till access and the pay", async () => {
        const { sent, type } = open(at, { ...owner, [CY]: [
            profile({}, "CASHIER", { payRate: null }),
            profile({ userStores: [{ ...till, canOpenDrawer: false, role: "BARISTA", isPrimary: true, store: { uuid: N, name: "North" } }] }, "BARISTA", { payRate: null }),
        ], [`/api/staff/u2/store-access/${N}`]: ok({}) });
        await type.selectOptions(await screen.findByLabelText("Role at North"), "Barista");
        await type.click(press("Change role"));
        await waitFor(() => expect(screen.getByLabelText<HTMLInputElement>("Can open a cash drawer").checked).toBe(false));
        expect(sent(`/api/staff/u2/store-access/${N}`)).toEqual([{ role: "BARISTA" }]);
        // The same address is read and changed; the canned answer suits both
        await type.click(screen.getByLabelText("Can open a cash drawer"));
        await type.click(press("Save till access"));
        await type.type(screen.getByLabelText(/Pay per hour/), "17.5");
        await type.click(press("Save pay"));
        await waitFor(() => expect(sent(CY).filter(Boolean)).toEqual([{ storeUuid: N, ...till }, { storeUuid: N, payRate: 1750 }]));
    });
    it("sets a PIN for someone who has none", async () => {
        const { sent, type } = open(at, { ...as("SHIFT_SUPERVISOR"), [CY]: [profile({ hasPin: false }), profile()], [`${CY}/reset-pin`]: ok({}) });
        expect(await screen.findByText("Needs PIN")).toBeTruthy();
        expect(screen.queryByText("Pay")).toBeNull();
        expect(screen.queryByLabelText("Role at North")).toBeNull();
        expect(screen.queryByRole("button", { name: "End employment…" })).toBeNull();
        await type.click(press("Set PIN…"));
        await type.type(screen.getByLabelText("PIN"), "9173");
        await type.type(screen.getByLabelText("PIN again"), "9173");
        await type.click(press("Save PIN"));
        expect(await screen.findByText("Cy can unlock the till with the new PIN.")).toBeTruthy();
        expect(sent(`${CY}/reset-pin`)).toEqual([{ storeUuid: N, newPin: "9173" }]);
        expect(document.body.innerHTML).not.toContain("9173");
    });
    it("ends their work only once the name is typed, and keeps saying what has to be done", async () => {
        const { sent, type } = open(at, { ...owner, [CY]: [profile(), profile({ tenantUsers: [], userStores: [] })], [`${CY}/terminate`]: ok({ revoked: { timeEntriesClosed: 1, drawersClosed: 1, shiftsCancelled: 2 } }) });
        await type.click(await screen.findByRole("button", { name: "End employment…" }));
        const confirm = screen.getByLabelText("Type Cy Lee to confirm");
        await type.type(confirm, "Cy");
        expect(press("End employment now")).toHaveProperty("disabled", true);
        await type.keyboard("{Enter}");
        expect(sent(`${CY}/terminate`)).toEqual([]);
        await type.type(confirm, " lee");
        await type.click(press("End employment now"));
        expect(await screen.findByText(/1 cash drawer was closed without a count/)).toBeTruthy();
        expect(screen.getByText("They were clocked out. 2 future shifts were cancelled.")).toBeTruthy();
        expect(sent(`${CY}/terminate`)).toEqual([{ storeUuid: N }]);
    });
    it("offers nothing for an equal, for oneself, or for someone the server won't show", async () => {
        const { router } = open(at, { ...as("MANAGER"), [CY]: profile({}, "STORE_MANAGER"), "/api/staff/u1": profile({ uuid: "u1" }, "MANAGER", { payRate: 2000 }), "/api/staff/u3": failed(403, "FORBIDDEN") });
        await screen.findByRole("heading", { name: "Cy Lee" });
        expect(screen.queryAllByRole("button", { name: /PIN|role|till|employment/i })).toEqual([]);
        await router.navigate(`${AT_NORTH}/u1`);
        expect(await screen.findByText("$20.00 an hour")).toBeTruthy();
        expect(screen.getByText(/Only someone above you/)).toBeTruthy();
        expect(screen.queryAllByRole("button", { name: /PIN|role|till|pay/i })).toEqual([]);
        await router.navigate(`${AT_NORTH}/u3`);
        expect(await screen.findByText(/You don't have access/)).toBeTruthy();
    });
});
