// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { account, type Answer, failed, hasSession, heading, ME, member, open, press, ROTATE } from "@/test/open-app";
import { category, product } from "@/test/menu";

const ok = (body: object): Answer => ({ body: { success: true, ...body } });
const S = "5b0c8f0e-3f1e-4a53-9a52-6d5d0c5f1a11";
const store = { uuid: S, name: "Bean", slug: "b", description: null, city: "Mogadishu", address: null, latitude: null, longitude: null, timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 0, serviceChargeRate: 0, isOpen: false };
const owner = (stores: boolean) => {
    const bean = member("Bean", { role: "TENANT_ADMIN", isOwner: true });
    return account([{ ...bean, stores: stores ? [{ uuid: S, name: "Bean", role: "ADMIN", timezone: "UTC" }] : [] }]);
};
const DAYS = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"];
const closed = ok({ data: DAYS.map((dayOfWeek) => ({ dayOfWeek, openTime: null, closeTime: null, isClosed: true, is24Hours: false })) });
const withPlan = ok({ subscription: { uuid: "sub", planUuid: "p", status: "ACTIVE" } });
const noPlan = failed(404, "NO_SUBSCRIPTION");
const latte = ok({ categories: [category("c", "Coffee", [product("p", "Latte")])] });

const TENANT = "/api/tenant";
const SUBSCRIPTION = "/api/subscriptions/current";
const PLANS = "/api/plans?isPublic=true";
const AUDIT = "/api/tenant/security/audit-logs?limit=200";
const HOURS = `/api/store/${S}/hours`;
const CATEGORIES = `/api/admin/menu/categories/${S}`;
const GROUPS = `/api/admin/menu/option-groups/store/${S}`;
const base = {
    [ROTATE]: hasSession, [ME]: owner(true), [SUBSCRIPTION]: withPlan, [HOURS]: closed, [AUDIT]: ok({ data: [] }),
    [CATEGORIES]: ok({ categories: [] }), [GROUPS]: ok({ optionGroups: [] }), [`/api/store/${S}`]: ok({ data: store }),
};

describe("the wizard", () => {
    it("starts with the business, and takes one that exists already for done", async () => {
        const { type, router, sent } = open("/", { ...base, [ME]: [account(), owner(false)], [TENANT]: failed(409, "TENANT_ALREADY_EXISTS"), [SUBSCRIPTION]: noPlan, [PLANS]: ok({ plans: [] }) });
        await heading("Tell us about your business");
        expect(router.state.location.pathname).toBe("/onboarding");
        expect(screen.getByLabelText("Contact email")).toHaveProperty("value", "ann@test.co");
        await type.click(press("Continue"));
        await screen.findByText("Enter the name of your business");
        expect(sent(TENANT)).toEqual([]);
        await type.type(screen.getByLabelText("Business name"), "Bean{Enter}");
        await heading("Choose a plan");
        await screen.findByText(/No plans available/);
        expect(sent(TENANT)).toEqual([{ name: "Bean", email: "ann@test.co" }]);
    });

    it("shows a plan's monthly price and limits, and that nothing is paid now", async () => {
        const quota = (quotaKey: string, limit: number) => ({ quotaKey, limit, limitType: "HARD" });
        const plan = {
            uuid: "p", name: "Starter", tagline: null, description: null, quotas: [quota("maxStores", 1), quota("maxProducts", 50)],
            prices: [{ interval: "YEARLY", intervalCount: 1, amount: 9900, currency: "USD", isDefault: true }, { interval: "MONTHLY", intervalCount: 1, amount: 999, currency: "USD", isDefault: false }],
        };
        const { type, sent } = open("/", { ...base, [ME]: owner(false), [SUBSCRIPTION]: [noPlan, withPlan], [PLANS]: ok({ plans: [plan] }), "/api/subscriptions": failed(409, "SUBSCRIPTION_EXISTS") });
        await screen.findByText("$9.99 a month");
        expect(screen.getByText("You won't pay anything now.")).toBeTruthy();
        for (const limit of ["Up to 1 store", "Any number of staff members", "Up to 50 menu items"]) expect(screen.getByText(limit)).toBeTruthy();
        await type.click(press("Choose Starter"));
        await heading("Add your store");
        expect(sent("/api/subscriptions")).toEqual([{ planUuid: "p", interval: "MONTHLY" }]);
    });

    it("asks for the store's time zone and says so when the plan has no room", async () => {
        const { type, sent } = open("/", { ...base, [ME]: owner(false), "/api/store": failed(409, "PLAN_LIMIT_REACHED") });
        await heading("Add your store");
        const zone = screen.getByLabelText("Time zone");
        await type.clear(zone);
        await type.type(zone, "Mars/Base");
        await type.type(screen.getByLabelText("City"), "Mogadishu{Enter}");
        await screen.findByText("Choose a time zone from the list");
        await type.clear(zone);
        await type.type(zone, "Africa/Nairobi");
        expect(screen.getByText(/there now/)).toBeTruthy();
        await type.click(press("Create store"));
        expect((await screen.findByRole("alert")).textContent).toContain("doesn't have room for another store");
        expect(sent("/api/store")).toEqual([{ name: "Bean", city: "Mogadishu", timezone: "Africa/Nairobi" }]);
    });

    it("refuses hours past midnight, copies a day to all, and warns when skipped", async () => {
        const bulk = `${HOURS}/bulk`;
        const { type, sent } = open("/", { ...base, [bulk]: failed(500, "INTERNAL_ERROR") });
        await heading("When are you open?");
        const closes = screen.getByLabelText("Monday closes");
        await type.clear(closes);
        await type.type(closes, "01:00");
        await type.click(press("Save hours"));
        await screen.findByText(/For midnight, enter 23:59/);
        expect(sent(bulk)).toEqual([]);
        await type.clear(closes);
        await type.type(closes, "20:00");
        await type.click(press("Copy Monday to all days"));
        await type.click(screen.getByLabelText("Friday closed"));
        await type.click(screen.getByLabelText("Saturday 24 hours"));
        await type.click(press("Save hours"));
        await waitFor(() => expect(sent(bulk)).toHaveLength(1));
        const { schedule } = sent(bulk)[0] as { schedule: Array<{ dayOfWeek: string }> };
        const day = (name: string) => schedule.find(({ dayOfWeek }) => dayOfWeek === name);
        expect(day("SUNDAY")).toMatchObject({ openTime: "08:00", closeTime: "20:00", isClosed: false });
        expect(day("FRIDAY")).toMatchObject({ openTime: null, closeTime: null, isClosed: true });
        expect(day("SATURDAY")).toMatchObject({ openTime: null, isClosed: false, is24Hours: true });
        expect(screen.getByText(/takes no orders until you set them/)).toBeTruthy();
        await type.click(press("Set hours later"));
        await heading("Tax and service charge");
    });

    it("wants no tax to be said, and shows what a customer pays", async () => {
        const pricing = `/api/store/${S}/pricing`;
        const saved = ok({ data: [{ action: "STORE_PRICING_UPDATED", storeUuid: S, createdAt: "2026-01-01T00:00:00Z" }] });
        const open24 = ok({ data: DAYS.map((dayOfWeek) => ({ dayOfWeek, openTime: null, closeTime: null, isClosed: false, is24Hours: true })) });
        const { type, sent } = open("/", { ...base, [HOURS]: open24, [AUDIT]: [ok({ data: [] }), saved], [pricing]: ok({ data: { storeUuid: S, taxRate: 0, serviceChargeRate: 10 } }) });
        await heading("Tax and service charge");
        const tax = await screen.findByLabelText("Tax (%)");
        await type.type(tax, "8.25");
        await type.type(screen.getByLabelText("Service charge (%)"), "10");
        expect(screen.getByText("$11.83")).toBeTruthy();
        await type.clear(tax);
        await type.click(press("Save"));
        await screen.findByText(/Enter a percentage/);
        await type.type(tax, "0");
        await screen.findByText(/tick “I don't charge tax”/);
        expect(sent(pricing)).toEqual([]);
        await type.click(screen.getByLabelText("I don't charge tax"));
        await type.click(press("Save"));
        await heading("Add your first items");
        expect(sent(pricing)).toEqual([{ taxRate: 0, serviceChargeRate: 10 }]);
    });
});

describe("afterwards", () => {
    it("the home page keeps a checklist until it is hidden", async () => {
        const { type, router } = open("/", { ...base, [CATEGORIES]: latte, "/api/tenant/staff/invitations": ok({ data: [] }), "/api/tenant/staff": ok({ data: [{ uuid: "m", userUuid: "u1", role: "TENANT_ADMIN", user: { name: "Ann", email: null, phoneNumber: "+252612345678" } }] }), [`/api/pos/terminals?storeUuid=${S}`]: ok({ data: { terminals: [] } }) });
        await heading("Overview");
        const list = within(await screen.findByRole("region", { name: "Finish setting up" }));
        expect(list.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
            "✓ Add items to your menu (done)", "○ Set your opening hours (to do)", "○ Set your tax (to do)", "○ Invite your staff (to do)", "○ Register a till (to do)",
        ]);
        await type.click(list.getByRole("link", { name: "Set your opening hours" }));
        await heading("When are you open?");
        await router.navigate("/overview");
        await type.click(await screen.findByRole("button", { name: "Hide this for now" }));
        expect(screen.queryByRole("region", { name: "Finish setting up" })).toBeNull();
    });

    it("someone who doesn't own the business has no wizard", async () => {
        const { router } = open("/onboarding", { ...base, [ME]: account([member("Bean", { role: "TENANT_ADMIN" })]) });
        await heading("Overview");
        expect(router.state.location.pathname).toBe("/overview");
    });
});
