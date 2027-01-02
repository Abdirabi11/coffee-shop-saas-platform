// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { at, ok } from "@/test/orders";

const store = ok({ data: { uuid: "s-North", name: "North", slug: "n", description: null, city: "X", address: null, latitude: null, longitude: null, timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 0, serviceChargeRate: 0, isOpen: true } });
const base = { ...at("MANAGER"), "/api/store/s-North": store };

describe("drawers", () => {
    const SESSIONS = "/api/financial/drawer-reports/stores/s-North/sessions?days=7&limit=200", SHIFT = "/api/financial/drawer-reports/d1/shift", SIGN_OFF = "/api/staff/cash-drawer/d1/approve-variance";
    const session = (uuid: string, extra: object = {}) => ({
        uuid, terminalId: "T1", drawerNumber: null, status: "RECONCILING", user: { uuid: "u9", firstName: "Cy", lastName: "Lee" }, sessionStart: "2027-01-01T08:00:00.000Z", sessionEnd: "2027-01-01T16:00:00.000Z",
        openingBalance: 10_000, expectedCash: 12_000, actualCash: 10_000, cashVariance: -2000, varianceApproved: false, totalSales: 2500, ...extra,
    });
    const sessions = (...all: object[]) => ok({ data: { sessions: all } });
    const shift = (extra: object = {}) => ok({ data: {
        drawer: { currency: "USD", status: "RECONCILING" }, session: { duration: "8h 0m" }, balances: { openingBalance: 10_000, cashRefunds: 500, expectedCash: 12_000, actualCash: 10_000, cashVariance: -2000 },
        transactions: { cash: { count: 2, total: 2500 }, card: { count: 0, total: 0 }, voided: { count: 0, total: 0 }, offline: { count: 1, variance: -150 } }, variance: { approved: false }, closingNotes: null,
        transactionLog: [
            { orderNumber: "N-1", amount: 1000, method: "CASH", processedAt: "2027-01-01T09:00:00.000Z", status: "PARTIALLY_REFUNDED", offlineSale: null },
            { orderNumber: "N-2", amount: 1500, method: "CASH", processedAt: "2027-01-01T10:00:00.000Z", status: "COMPLETED", offlineSale: { collectedAmount: 1350, variance: -150, soldAt: "2027-01-01T09:30:00.000Z" } },
        ], ...extra,
    } });
    const show = (answers: Record<string, Answer | Answer[]>) => open("/s/s-North/drawers", { ...base, ...answers });

    it("show the difference, what of it was sold offline, and take a sign-off", async () => {
        const { sent, type } = show({ [SESSIONS]: [sessions(session("d1")), sessions(session("d1", { status: "CLOSED", varianceApproved: true }))], [SHIFT]: shift(), [SIGN_OFF]: [failed(403, "VARIANCE_SELF_APPROVE"), ok({ drawer: {} })] });
        const [, row] = await screen.findAllByRole("row");
        expect(row!.textContent).toMatch(/\$120\.00\$100\.00\$20\.00 shortWaiting for a sign-off/);
        await type.click(press("Report of Cy Lee, T1"));
        const dialog = within(await screen.findByRole("dialog"));
        expect((await dialog.findByText(/taken while the till was offline/)).textContent).toContain("$1.50 short");
        expect(dialog.getByText(/N-2/).textContent).toContain("Offline, $13.50 collected ($1.50 short)");
        expect(dialog.getByText(/N-1/).textContent).toContain("Partly refunded");
        await type.click(dialog.getByRole("button", { name: "Accept the difference" }));
        expect(await dialog.findByText(/your own drawer, so someone else/)).toBeTruthy();
        await type.click(dialog.getByRole("button", { name: "Accept the difference" }));
        await waitFor(() => expect(sent(SIGN_OFF)).toEqual([{}, {}]));
        await type.click(dialog.getByRole("button", { name: "Close" }));
        expect(await screen.findByText("Closed, signed off")).toBeTruthy();
    });

    it("don't offer one's own, and can be narrowed to what waits", async () => {
        const { type } = show({
            [SESSIONS]: sessions(session("d0", { status: "OPEN", sessionEnd: null, expectedCash: null, actualCash: null, cashVariance: null }), session("d1", { user: { uuid: "u1", firstName: "Ann", lastName: "A" }, actualCash: null, cashVariance: null })), [SHIFT]: shift(),
        });
        expect(await screen.findByText("Waiting for a count", { selector: "td" })).toBeTruthy();
        await type.selectOptions(screen.getByLabelText("Show"), "waiting");
        expect(screen.getAllByRole("row")).toHaveLength(2);
        await type.click(press("Report of Ann A, T1"));
        expect(await screen.findByText("This was your own drawer, so someone else has to sign it off.")).toBeTruthy();
        expect(screen.queryByRole("button", { name: /Accept|Save the count/ })).toBeNull();
    });
});

describe("the daily close", () => {
    const AT = "/api/financial/reconciliation", day = (date: string) => `${AT}/stores/s-North/daily?date=${date}`, DAYS = `${AT}/stores/s-North/history?days=30`, RESOLVE = `${AT}/r1/resolve`;
    const figures = (extra: object = {}) => ({
        uuid: "r1", date: "2026-12-30T00:00:00.000Z", timezone: "UTC", status: "NEEDS_REVIEW", grossCollected: 9000, refundsTotal: 1000, providerFees: 250, netCollected: 7750, ordersTotal: 9500, totalVariance: -500, cashVariance: 300, hasVariance: true, ...extra,
    });
    const report = (extra: object = {}) => ok({ data: { ...figures(), cashDeclared: 4000, cardDeclared: 2000, onlineDeclared: 3000, cashRefunds: 1000, cardRefunds: 0, onlineRefunds: 0, missingPayments: ["o7"], extraPayments: [], resolvedAt: null, resolutionNotes: null, ...extra } });
    const show = (path: string, answers: Record<string, Answer | Answer[]>) => open(`/s/s-North/daily-close${path}`, { ...base, [DAYS]: ok({ data: { reports: [figures(), figures({ uuid: "r2", date: "2026-12-29T00:00:00.000Z", hasVariance: false, status: "RECONCILED" })] } }), ...answers });

    it("says what came in, what went out and what doesn't add up, and takes an answer", async () => {
        const { sent, type } = show("?date=2026-12-30", { [day("2026-12-30")]: [report(), report({ status: "RESOLVED", resolutionNotes: "Wrong price typed", resolvedAt: "2026-12-31T09:00:00.000Z" })], [RESOLVE]: ok({ data: {} }) });
        expect((await screen.findByRole("group", { name: "Net" })).textContent).toBe("$90.00 taken − $10.00 refunded − $2.50 provider fees = $77.50 net");
        expect(screen.getByRole("row", { name: "Online $30.00 $0.00" })).toBeTruthy();
        const wrong = within(screen.getByRole("region", { name: "What doesn't add up" }));
        expect(wrong.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([expect.stringContaining("$5.00 short"), expect.stringContaining("$3.00 over"), "Completed orders without a payment: order 1"]);
        await type.type(screen.getByLabelText("What happened"), "Typo");
        await type.click(press("Save"));
        expect(await screen.findByText(/at least 10 characters/)).toBeTruthy();
        await type.type(screen.getByLabelText("What happened"), " in a price");
        await type.selectOptions(screen.getByLabelText("What to do with it"), "CORRECTED");
        await type.click(press("Save"));
        expect(await screen.findByText(/Wrong price typed/)).toBeTruthy();
        expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
        expect(sent(RESOLVE)).toEqual([{ resolution: "CORRECTED", resolutionNotes: "Typo in a price" }]);
    });

    it("isn't zeros for a day that isn't closed, and leads to the ones that are", async () => {
        const { router, type } = show("?date=2026-12-31", { [day("2026-12-31")]: ok({ data: { status: "NOT_AVAILABLE", date: "2026-12-31T00:00:00.000Z" } }), [day("2026-12-30")]: report() });
        const closed = within(await screen.findByRole("region", { name: "Thu, Dec 31, 2026" }));
        expect(await closed.findByText("Not closed yet.")).toBeTruthy();
        expect(closed.queryByText(/\$/)).toBeNull();
        const list = within(screen.getByRole("region", { name: "Closed days" }));
        expect(await list.findAllByRole("row")).toHaveLength(3);
        await type.click(list.getByLabelText("Only what isn't resolved"));
        await type.click(list.getByRole("button", { name: "Wed, Dec 30, 2026" }));
        expect(router.state.location.search).toBe("?date=2026-12-30");
        expect(await screen.findByRole("group", { name: "Net" })).toBeTruthy();
        expect(list.getAllByRole("row")).toHaveLength(2);
    });

    it("is for managers", async () => {
        open("/s/s-North/daily-close", { ...base, ...at("SHIFT_SUPERVISOR") });
        expect(await screen.findByText(/You don't have access/)).toBeTruthy();
        expect(screen.queryByRole("link", { name: "Drawers" })).toBeNull();
    });
});
