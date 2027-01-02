// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { account, type Answer, failed, hasSession, heading, ME, open, press, ROTATE } from "@/test/open-app";

const P = "/api/admin/platform";
const ok = (data: object): Answer => ({ body: { success: true, data } });
const me = account([], "SUPER_ADMIN") as { body: { data: object } };
const owner = { uuid: "o1", firstName: "Amina", lastName: "Yusuf", email: "amina@bean.test", phoneNumber: "+252611111111" };
const row = (over: object = {}) => ({
    uuid: "b1", name: "Bean", slug: "bean", email: "hi@bean.test", status: "ACTIVE", createdAt: "2027-01-01T10:00:00.000Z", suspendedAt: null, suspendedReason: null,
    owner, subscription: { status: "TRIALING", plan: { uuid: "p1", name: "Starter", tier: "STARTER" } }, storesCount: 1, ...over,
});
const suspended = { status: "SUSPENDED", suspendedAt: "2027-01-02T10:00:00.000Z", suspendedReason: "Unpaid" };
const detail = (over: object = {}) => ok({
    ...row(), phone: null, stores: [{ uuid: "s1", name: "North", city: "Mogadishu", timezone: "Africa/Mogadishu", status: "ACTIVE" }],
    subscription: { status: "TRIALING", plan: { uuid: "p1", name: "Starter", tier: "STARTER" }, planVersion: 2, interval: "MONTHLY", currency: "USD", currentPeriodAmount: 1900, currentPeriodEnd: "2027-02-01T00:00:00.000Z", trialEnd: "2027-01-15T12:00:00.000Z" },
    usage: [{ key: "maxStores", used: 1, limit: 1 }, { key: "maxStaff", used: 3, limit: null }], ...over,
});
const person = (over: object = {}) => ({
    ...owner, globalRole: "CUSTOMER", createdAt: "2027-01-01T10:00:00.000Z", lastLoginAt: null, isBanned: false, bannedAt: null, banReason: null,
    memberships: [{ role: "TENANT_ADMIN", tenant: { uuid: "b1", name: "Bean" } }], ...over,
});
const page = (what: string, rows: object[], total = rows.length, offset = 0) => ok({ [what]: rows, pagination: { total, limit: 25, offset, hasMore: offset + 25 < total } });
const show = (path: string, answers: Record<string, Answer | Answer[]>) => open(path, {
    [ROTATE]: hasSession, [ME]: { body: { ...me.body, data: { ...me.body.data, has2FA: true } } },
    [`${P}/maintenance`]: ok({ enabled: false, message: null }), "/api/admin/dashboard/tenant-health": ok({ pastDue: 0, trialing: 1 }), ...answers,
});

describe("businesses", () => {
    it("can be searched, filtered and paged, a new search starting over", async () => {
        const { router, type } = show("/platform/businesses", {
            [`${P}/tenants?limit=25&offset=0`]: page("tenants", [row()], 30),
            [`${P}/tenants?limit=25&offset=25`]: page("tenants", [row({ uuid: "b2", name: "Leaf", slug: "leaf" })], 30, 25),
            [`${P}/tenants?limit=25&offset=0&status=SUSPENDED`]: page("tenants", [row({ name: "Shut", ...suspended })]),
            [`${P}/tenants?search=nobody&limit=25&offset=0&status=SUSPENDED`]: page("tenants", []),
        });
        await screen.findByRole("link", { name: "Bean" });
        expect(screen.getByText("1 to 25 of 30")).toBeTruthy();
        await type.click(press("Next"));
        await screen.findByRole("link", { name: "Leaf" });
        expect(press("Next")).toHaveProperty("disabled", true);
        await type.selectOptions(screen.getByLabelText("Status"), "SUSPENDED");
        const shut = (await screen.findByRole("link", { name: "Shut" })).closest("tr")!;
        expect(within(shut).getByText("Unpaid")).toBeTruthy();
        await type.type(screen.getByLabelText("Find a business"), "nobody{Enter}");
        await screen.findByText("No business matches.");
        expect(router.state.location.search).toBe("?search=nobody&status=SUSPENDED");
    });

    it("are suspended with a reason and the short name typed", async () => {
        const SUSPEND = `${P}/tenants/b1/suspend`;
        const { sent, type } = show("/platform/businesses/b1", { [`${P}/tenants/b1`]: [detail(), detail(suspended)], [SUSPEND]: ok({}) });
        await screen.findByText("Stores: 1 of 1, no room for more");
        expect(screen.getByText("Staff: 3")).toBeTruthy();
        expect(screen.getByText(/\$19\.00 \(monthly\), which the platform doesn't charge yet/)).toBeTruthy();

        await type.click(press("Suspend…"));
        await type.type(screen.getByLabelText("Type bean to confirm"), "Bean");
        await type.click(press("Suspend this business"));
        expect(await screen.findByText("Say why, in a few words")).toBeTruthy();
        expect(sent(SUSPEND)).toEqual([]);
        await type.type(screen.getByLabelText("Why"), "Unpaid");
        await type.clear(screen.getByLabelText("Type bean to confirm"));
        await type.type(screen.getByLabelText("Type bean to confirm"), "bean");
        await type.click(press("Suspend this business"));
        await screen.findByRole("button", { name: "Reactivate…" });
        expect(sent(SUSPEND)).toEqual([{ reason: "Unpaid" }]);
        expect(screen.getByRole("region", { name: "Status" }).textContent).toContain(": Unpaid");
    });

    it("are reactivated, and another admin having done so is said", async () => {
        const { type } = show("/platform/businesses/b1", { [`${P}/tenants/b1`]: detail(suspended), [`${P}/tenants/b1/reactivate`]: failed(409, "TENANT_NOT_SUSPENDED") });
        await type.click(await screen.findByRole("button", { name: "Reactivate…" }));
        await type.type(screen.getByLabelText("Type bean to confirm"), "bean{Enter}");
        await screen.findByText("Someone else already reactivated this business.");
    });
});

describe("people", () => {
    const LIST = `${P}/users?limit=25&offset=0`;
    it("are banned with a reason, and let back in", async () => {
        const { router, sent, type } = show("/platform/people", {
            [LIST]: page("users", [person()]),
            [`${P}/users?search=amina&limit=25&offset=0`]: [page("users", [person()]), page("users", [person({ isBanned: true, banReason: "Fraud" })]), page("users", [person()])],
            [`${P}/users/o1/ban`]: ok({}), [`${P}/users/o1/unban`]: ok({}),
        });
        await type.type(await screen.findByLabelText("Find a person"), "amina{Enter}");
        await waitFor(() => expect(screen.queryByText("Loading…")).toBeNull());
        expect(router.state.location.search).toBe(""); // what was typed stays out of the browser's history
        await type.click(press("Ban Amina Yusuf"));
        await type.type(screen.getByLabelText("Why"), "Fraud");
        await type.click(press("Ban this person"));
        await type.click(await screen.findByRole("button", { name: "Lift the ban on Amina Yusuf" }));
        expect(sent(`${P}/users/o1/ban`)).toEqual([{ reason: "Fraud" }]);
        await type.click(press("Lift the ban"));
        await screen.findByRole("button", { name: "Ban Amina Yusuf" });
        expect(sent(`${P}/users/o1/unban`)).toHaveLength(1);
    });

    it("who run the platform can't be", async () => {
        show("/platform/people", { [LIST]: page("users", [person({ uuid: "u1", firstName: "Me" }), person({ uuid: "a2", firstName: "Other", globalRole: "SUPER_ADMIN" })]) });
        await heading("People");
        expect(await screen.findByText("You")).toBeTruthy();
        expect(screen.getByText("Platform admin")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /^Ban/ })).toBeNull();
    });
});
