// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { account, type Answer, failed, hasSession, heading, ME, open, press, ROTATE } from "@/test/open-app";

const P = "/api/admin/platform", W = "/api/admin/webhooks", PLANS = `${P}/plans`;
const ok = (data: unknown): Answer => ({ body: { success: true, data } });
const done: Answer = { body: { success: true } };
const me = account([], "SUPER_ADMIN") as { body: { data: object } };
const price = (interval: string, amount: number, over: object = {}) => ({ uuid: interval + amount, interval, intervalCount: 1, amount, currency: "USD", isActive: true, ...over });
const quota = (quotaKey: string, limit: number, over: object = {}) => ({ quotaKey, limit, limitType: "HARD", enforced: true, ...over });
const version = (number: number, isActive = true) => ({ uuid: `v${number}`, version: number, isActive, changeDescription: null, features: { loyalty: true }, createdAt: "2027-01-01T10:00:00.000Z" });
const plan = (over: object = {}) => ({
    uuid: "p1", name: "Growth", tier: "STARTER", description: null, isActive: true, isPublic: false, trialDays: 14, subscribers: 2,
    prices: [price("MONTHLY", 1900)], quotas: [quota("maxStores", 2)], versions: [version(1)], ...over,
});
const show = (path: string, answers: Record<string, Answer | Answer[]>) => open(path, {
    [ROTATE]: hasSession, [ME]: { body: { ...me.body, data: { ...me.body.data, has2FA: true } } }, [`${P}/maintenance`]: ok({ enabled: false, message: null }), ...answers,
});

describe("plans", () => {
    it("are listed without the disabled ones, which can be shown", async () => {
        const { type } = show("/platform/plans", { [PLANS]: ok([plan(), plan({ uuid: "p2", name: "Old", isActive: false, isPublic: true, subscribers: 1, prices: [price("YEARLY", 9900), price("MONTHLY", 1, { isActive: false })] })]) });
        const row = (await screen.findByRole("link", { name: "Growth" })).closest("tr")!;
        expect(row.textContent).toContain("Not offered$19.00 a month2 businesses");
        expect(screen.queryByRole("link", { name: "Old" })).toBeNull();
        await type.selectOptions(screen.getByLabelText("Show"), "disabled");
        expect((await screen.findByRole("link", { name: "Old" })).closest("tr")!.textContent).toContain("Disabled$99.00 a year1 business");
    });

    it("are created, and opened to be finished", async () => {
        const fresh = plan({ uuid: "p9", name: "Fresh", subscribers: 0, prices: [], quotas: [], versions: [] });
        const { router, sent, type } = show("/platform/plans", { [PLANS]: [ok([]), ok([fresh])], "/api/plans": { status: 201, body: { success: true, plan: { uuid: "p9" } } } });
        await type.click(await screen.findByRole("button", { name: "New plan…" }));
        await type.type(screen.getByLabelText("Name"), "Fresh");
        await type.clear(screen.getByLabelText("Days of a trial"));
        await type.type(screen.getByLabelText("Days of a trial"), "0");
        await type.click(press("Create the plan"));
        await screen.findByText("1 to 90 days");
        await type.type(screen.getByLabelText("Days of a trial"), "{Backspace}30");
        await type.click(press("Create the plan"));
        await heading("Fresh");
        expect(router.state.location.pathname).toBe("/platform/plans/p9");
        expect(sent("/api/plans")).toEqual([{ name: "Fresh", tier: "STARTER", trialDays: 30 }]);
        expect(screen.getByText(/It needs a monthly price and a version before/)).toBeTruthy();
        expect(press("Offer it at sign-up")).toHaveProperty("disabled", true);
        expect(screen.queryByRole("button", { name: "New version…" })).toBeNull();
    });

    it("say what a change does to those on it", async () => {
        const QUOTA = `${PLANS}/p1/quotas/maxStores`, ADD = "/api/plans/p1/quotas", VERSION = "/api/plans/p1/versions";
        const { sent, type } = show("/platform/plans/p1", { [PLANS]: ok([plan({ quotas: [quota("maxStores", 2), quota("maxProducts", 9, { enforced: false })] })]), [QUOTA]: done, [ADD]: done, [VERSION]: done });
        await heading("Growth");
        expect(screen.getByText(/keeps the price and the version it subscribed with/)).toBeTruthy();
        expect(screen.queryByRole("button", { name: /Products/ })).toBeNull();

        await type.click(press("Stores: change the limit"));
        expect(screen.getByRole("dialog").textContent).toContain("This applies at once to 2 businesses.");
        await type.clear(screen.getByLabelText("At most"));
        await type.type(screen.getByLabelText("At most"), "0{Enter}");
        await screen.findByText("Enter a whole number from 1");
        await type.clear(screen.getByLabelText("At most"));
        await type.type(screen.getByLabelText("At most"), "5{Enter}");
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(sent(QUOTA)).toEqual([{ limit: 5 }]);

        await type.click(press("Staff: set a limit"));
        await type.type(screen.getByLabelText("At most"), "10{Enter}");
        await waitFor(() => expect(sent(ADD)).toEqual([{ quotaKey: "maxStaff", quotaName: "Staff", limit: 10 }]));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());

        await type.click(press("New version…"));
        expect(screen.getByRole("dialog").textContent).toContain("Businesses on the plan now stay on their version.");
        await type.type(screen.getByLabelText("What changed"), "More stores{Enter}");
        // Carries over what this page doesn't show
        await waitFor(() => expect(sent(VERSION)).toEqual([{ priceMonthly: 1900, features: { loyalty: true }, quotas: { maxStores: 2 }, changeDescription: "More stores" }]));
    });

    it("get one price for each period", async () => {
        const PRICES = "/api/plans/p1/prices";
        const { sent, type } = show("/platform/plans/p1", { [PLANS]: [ok([plan()]), ok([plan({ prices: [price("MONTHLY", 1900), price("YEARLY", 19050)] })])], [PRICES]: done });
        await type.click(await screen.findByRole("button", { name: "Add a price…" }));
        expect(within(screen.getByLabelText("For")).getAllByRole("option").map(({ textContent }) => textContent)).toEqual(["a quarter", "a year"]);
        await type.selectOptions(screen.getByLabelText("For"), "YEARLY");
        await type.type(screen.getByLabelText("Price (USD)"), "0{Enter}");
        await screen.findByText(/Enter a price above 0/);
        await type.type(screen.getByLabelText("Price (USD)"), "{Backspace}190.50{Enter}");
        await screen.findByText("$190.50 a year");
        expect(sent(PRICES)).toEqual([{ interval: "YEARLY", amount: 19050, currency: "USD" }]);
    });

    it("are offered, and disabled after a word about who is on them", async () => {
        const OFFER = `${PLANS}/p1/visibility`, DISABLE = "/api/plans/p1/disable";
        const { calls, sent, type } = show("/platform/plans/p1", { [PLANS]: [ok([plan()]), ok([plan({ isPublic: true })]), ok([plan({ isPublic: true, isActive: false })])], [OFFER]: [failed(409, "PLAN_NOT_READY"), done], [DISABLE]: done });
        await type.click(await screen.findByRole("button", { name: "Offer it at sign-up" }));
        await screen.findByText("To be offered, a plan needs a monthly price and a version.");
        await type.click(press("Offer it at sign-up"));
        await screen.findByRole("button", { name: "Stop offering it" });
        expect(sent(OFFER)).toEqual([{ isPublic: true }, { isPublic: true }]);
        await type.click(press("Disable…"));
        expect(screen.getByRole("dialog").textContent).toContain("The 2 businesses on it now stay on it, with the same price and limits.");
        expect(calls.some(({ path }) => path === DISABLE)).toBe(false);
        await type.click(press("Disable this plan"));
        await screen.findByRole("button", { name: "Enable, and offer it again" });
    });
});

describe("payment notices", () => {
    const notice = (over: object = {}) => ({ uuid: "w1", provider: "STRIPE", eventUuid: "evt_1", eventType: "charge.refunded", errorMessage: "no such payment", attemptCount: 1, status: "FAILED", createdAt: "2027-01-01T10:00:00.000Z", payload: { card: "4242" }, ...over });
    const list = (rows: object[]): Answer => ({ body: { success: true, data: rows, meta: { page: 1, limit: 25, total: rows.length, pages: 1 } } });
    const FAILED = `${W}/dlq?status=FAILED&page=1&limit=25`;

    it("are tried again; the reason is kept up to date, and a success is said", async () => {
        const { type } = show("/platform/payment-notices", { [FAILED]: [list([notice()]), list([notice({ attemptCount: 2, errorMessage: "still none" })]), list([])], [`${W}/dlq/w1/retry`]: [failed(500, "INTERNAL_ERROR"), done] });
        await type.click(await screen.findByRole("button", { name: "Try Stripe charge.refunded (evt_1) again" }));
        await screen.findByText("It failed again. What went wrong is listed with it.");
        await screen.findByText("still none");
        await type.click(press("Try Stripe charge.refunded (evt_1) again"));
        await screen.findByText("None are waiting.");
        expect(screen.getByText("Stripe charge.refunded (evt_1) was processed.").role).toBe("status");
    });

    it("are given up with a reason, and are still there to try again", async () => {
        const ABANDON = `${W}/dlq/w1/abandon`;
        const { sent, type } = show("/platform/payment-notices", { [FAILED]: [list([notice()]), list([])], [`${W}/dlq?status=ABANDONED&page=1&limit=25`]: list([notice({ status: "ABANDONED", errorMessage: "A test order" })]), [ABANDON]: done });
        await type.click(await screen.findByRole("button", { name: "Give up on Stripe charge.refunded (evt_1)" }));
        await type.click(press("Give up on it"));
        await screen.findByText("Say why, in a few words");
        await type.type(screen.getByLabelText("Why"), "A test order{Enter}");
        await screen.findByText("None are waiting.");
        expect(sent(ABANDON)).toEqual([{ reason: "A test order" }]);
        await type.selectOptions(screen.getByLabelText("Show"), "ABANDONED");
        await screen.findByText("A test order");
        expect(press("Try Stripe charge.refunded (evt_1) again")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /Give up/ })).toBeNull();
    });
});
