// @vitest-environment jsdom
import { ApiError } from "@coffee-shop/api-client";
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { addDays } from "@/features/dashboard/range";
import { describeError } from "@/lib/errors";
import { account, type Answer, failed, hasSession, heading, ME, member, open, press, ROTATE } from "@/test/open-app";

const admin = (has2FA = true): Answer => {
    const { body } = account([], "SUPER_ADMIN") as { body: { data: object } };
    return { body: { ...body, data: { ...body.data, has2FA } } };
};
const ok = (data: object): Answer => ({ body: { success: true, data } });
const today = new Date().toISOString().slice(0, 10);
const during = (days: number) => `?${new URLSearchParams({ dateFrom: `${addDays(today, 1 - days)}T00:00:00.000Z`, dateTo: `${today}T23:59:59.999Z` })}`;
const DASHBOARD = "/api/admin/dashboard", MAINTENANCE = "/api/admin/platform/maintenance";
const overview = (period: number) => ok({
    tenants: { total: 12, active: 11, suspended: 1 }, subscriptions: { active: 7, trialing: 3, cancelled: 2 }, revenue: { total: 900_000, period },
    orders: { total: 4000, period: 210 }, stores: { total: 15, active: 14 }, users: { total: 88 },
});
const answers = {
    [ROTATE]: hasSession, [ME]: admin(),
    [MAINTENANCE]: ok({ enabled: false, message: null }),
    [`${DASHBOARD}/health`]: ok({ activity: { orders24h: 31, payments24h: 29, signups24h: 2 }, issues: { failedPayments24h: 1 } }),
    [`${DASHBOARD}/risk`]: ok({ payments: { failed7d: 6 } }),
    [`${DASHBOARD}/tenant-health`]: ok({ pastDue: 4, trialing: 3 }),
    [`${DASHBOARD}/alerts?limit=20`]: ok({ alerts: [{ uuid: "a1", level: "CRITICAL", title: "Orphaned payment", message: "Paid, but without an order", createdAt: "2027-01-01T10:00:00.000Z" }] }),
    "/api/admin/webhooks/statistics": { body: { success: true, statistics: { dlqCount: 5 } } },
    ...Object.fromEntries([30, 7].flatMap((days) => [
        [`${DASHBOARD}/overview${during(days)}`, overview(days === 30 ? 123_456 : 2_000)],
        [`${DASHBOARD}/growth${during(days)}`, ok({ tenants: { current: 3 } })],
        [`${DASHBOARD}/revenue${during(days)}`, ok({ byMethod: [{ method: "CASH", revenue: 100_000, count: 180 }], invoices: { revenue: 4_900, count: 1 } })],
    ])),
};
const tile = (name: string) => screen.findByRole("group", { name });

describe("who gets in", () => {
    it("nobody else: to them there is no such page", async () => {
        const { calls } = open("/platform", { ...answers, [ME]: account([member("Bean", { isOwner: true })]) });
        await heading("Page not found");
        expect(calls.some(({ path }) => path.includes("/admin/"))).toBe(false);
    });

    it.each(["/platform", "/platform/maintenance", "/", "/account/password"])("without two-factor sign-in, %s leads to setting it up", async (path) => {
        const { calls, router } = open(path, { ...answers, [ME]: admin(false) });
        await heading("Two-factor sign-in");
        expect(router.state.location.pathname).toBe("/account/two-factor");
        expect(screen.getByText(/two-factor sign-in comes first/)).toBeTruthy();
        expect(screen.queryByRole("link", { name: "Back to work" })).toBeNull();
        expect(calls.some(({ path: to }) => to.includes("/admin/"))).toBe(false);
    });
});

describe("the overview", () => {
    it("keeps the businesses' money apart from the platform's, and names no business", async () => {
        const { calls, type } = open("/", answers);
        const orders = await screen.findByRole("region", { name: "Order money: the businesses' own" });
        expect(within(orders).getByRole("group", { name: "Paid at tills in this period" }).textContent).toContain("$1,234.56");
        expect((await within(orders).findByRole("group", { name: "Cash" })).textContent).toContain("$1,000.00");
        const plans = screen.getByRole("region", { name: "Plan money: the platform's" });
        expect(plans.textContent).toContain("doesn't charge businesses yet");
        expect((await within(plans).findByRole("group", { name: "Invoices marked as paid in this period" })).textContent).toContain("$49.00");
        expect((await tile("Payment notices not processed")).textContent).toContain("5");
        expect(await screen.findByText("Orphaned payment")).toBeTruthy();

        await type.selectOptions(screen.getByLabelText("Period"), "7");
        await waitFor(() => expect(screen.getByRole("group", { name: "Paid at tills in this period" }).textContent).toContain("$20.00"));
        expect(calls.filter(({ path }) => path.includes("/admin/")).every(({ tenant }) => tenant === undefined)).toBe(true);
    });

    it("shows the rest when one part fails", async () => {
        open("/platform", { ...answers, [`${DASHBOARD}/risk`]: failed(500, "RISK_FETCH_FAILED") });
        expect((await tile("Subscriptions past due")).textContent).toContain("4");
        expect(await screen.findByText(/Something went wrong/)).toBeTruthy();
        expect((await tile("Businesses")).textContent).toContain("11 active, 1 suspended");
    });
});

describe("maintenance", () => {
    it("goes on only with the word typed, and the shell says so", async () => {
        const on = ok({ enabled: true, message: "Back at 9" });
        const { sent, type } = open("/platform/maintenance", { ...answers, [MAINTENANCE]: [ok({ enabled: false, message: null }), on] });
        await screen.findByText("Maintenance is off");
        await type.type(await screen.findByLabelText("What to tell people (optional)"), "Back at 9");
        await type.type(screen.getByLabelText("Type maintenance to confirm"), "yes");
        await type.click(press("Turn maintenance on"));
        expect(await screen.findByText("Type maintenance to confirm", { selector: "p" })).toBeTruthy();
        expect(sent(MAINTENANCE).filter(Boolean)).toEqual([]);

        await type.clear(screen.getByLabelText("Type maintenance to confirm"));
        await type.type(screen.getByLabelText("Type maintenance to confirm"), "Maintenance");
        await type.click(press("Turn maintenance on"));
        await screen.findByText("Maintenance is on: businesses can't work");
        expect(sent(MAINTENANCE).filter(Boolean)).toEqual([{ enabled: true, message: "Back at 9" }]);
        expect(screen.getByText(/People are told: “Back at 9”/)).toBeTruthy();
    });

    it("goes off with one click", async () => {
        const { sent, type } = open("/platform/maintenance", { ...answers, [MAINTENANCE]: [ok({ enabled: true, message: null }), ok({ enabled: false, message: null })] });
        await type.click(await screen.findByRole("button", { name: "Turn maintenance off" }));
        await screen.findByText("Maintenance is off");
        expect(sent(MAINTENANCE).filter(Boolean)).toEqual([{ enabled: false }]);
    });

    it("tells people what the admin wrote, or the usual words", () => {
        const told = (message: string) => describeError(new ApiError({ status: 503, code: "MAINTENANCE_MODE", message })).message;
        expect(told("Back at 9")).toBe("Back at 9");
        expect(told("Service under maintenance")).toMatch(/We're doing maintenance/);
    });
});
