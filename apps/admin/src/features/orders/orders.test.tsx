// @vitest-environment jsdom
import type { KitchenTicket } from "@coffee-shop/shared-types";
import { act, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { failed, heading, open, press } from "@/test/open-app";
import { ACTIVE, at, detail, ok, refund, refundsAt, row } from "@/test/orders";

const column = (name: string) => within(screen.getByRole("region", { name }));
const board = (...orders: object[]) => ok({ orders });
const asked = (calls: Array<{ path: string }>, path: string) => calls.filter((call) => call.path === path).length;
const timestamp = "2027-01-01T09:40:00.000Z";
const ticket = (uuid: string): KitchenTicket => ({
    uuid, orderNumber: `N-${uuid}`, orderType: "TAKEAWAY", status: "PAID", tableNumber: null, customerName: null, customerNotes: null, createdAt: timestamp, paidAt: timestamp,
    statusChangedAt: timestamp, source: "ONLINE", items: [{ uuid: "i9", productName: "Tea", quantity: 1, specialInstructions: null, modifiers: [] }],
});

afterEach(() => void vi.useRealTimers());

describe("the board", () => {
    it("shows each order under its status and follows the events without asking again", async () => {
        const { live, calls } = open("/s/s-North/orders", { ...at("SHIFT_SUPERVISOR"), [ACTIVE]: board(row("o1", "PAID"), row("o2", "READY")) });
        await heading("Live orders");
        await screen.findByRole("link", { name: "N-o1" });
        expect(column("To prepare").getByText("(Oat)", { exact: false })).toBeTruthy();
        expect(screen.getByText("Live")).toBeTruthy();

        live.emit("order:new", { order: ticket("o3"), timestamp });
        live.emit("order:new", { order: ticket("o3"), timestamp });
        await waitFor(() => expect(column("To prepare").getAllByRole("link").map((link) => link.textContent)).toEqual(["N-o1", "N-o3"]));
        live.emit("order:status-changed", { orderUuid: "o1", from: "PAID", to: "PREPARING", timestamp });
        await waitFor(() => expect(column("Preparing").getByRole("link", { name: "N-o1" })).toBeTruthy());
        live.emit("order:status-changed", { orderUuid: "o2", from: "READY", to: "COMPLETED", timestamp });
        await waitFor(() => expect(screen.queryByRole("link", { name: "N-o2" })).toBeNull());
        expect(asked(calls, ACTIVE)).toBe(1);

        // One it was never told about
        live.emit("order:status-changed", { orderUuid: "o7", from: "PAID", to: "PREPARING", timestamp });
        await waitFor(() => expect(asked(calls, ACTIVE)).toBe(2));
    });

    it("asks again after a reconnect, and every 30 seconds while it isn't live", async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true });
        const { live, calls } = open("/s/s-North/orders", { ...at("MANAGER"), [ACTIVE]: [board(), board(row("o1", "PAID")), board(row("o1", "PAID"), row("o2", "PAID"))] });
        await waitFor(() => expect(screen.getAllByText("None")).toHaveLength(3));
        await act(() => vi.advanceTimersByTimeAsync(65_000));
        expect(asked(calls, ACTIVE)).toBe(1);

        live.set("reconnecting");
        expect(screen.getByText("Not live. Checking for changes every 30 seconds.")).toBeTruthy();
        await act(() => vi.advanceTimersByTimeAsync(31_000));
        expect(screen.getByRole("link", { name: "N-o1" })).toBeTruthy();
        live.set("live");
        act(() => live.resync());
        await screen.findByRole("link", { name: "N-o2" });
    });

    it("doesn't let an answer that is older than an event undo it", async () => {
        let answerLate: (body: unknown) => void = () => {};
        const late = new Promise((resolve) => { answerLate = resolve; });
        const { live, api, calls } = open("/s/s-North/orders", { ...at("MANAGER"), [ACTIVE]: [board(row("o1", "PAID")), { body: late }, board(row("o1", "READY"))] });
        await screen.findByRole("link", { name: "N-o1" });
        void api.queries.invalidateQueries();
        await waitFor(() => expect(asked(calls, ACTIVE)).toBe(2));
        live.emit("order:status-changed", { orderUuid: "o1", from: "PREPARING", to: "READY", timestamp });
        await waitFor(() => expect(column("Ready").getByRole("link", { name: "N-o1" })).toBeTruthy());
        await act(async () => answerLate(board(row("o1", "PAID")).body));
        expect(column("Ready").getByRole("link", { name: "N-o1" })).toBeTruthy();
    });
});

describe("the list", () => {
    it("searches by the store's own days and keeps the filters in the address", async () => {
        const first = "/api/order?storeUuid=s-North&page=1&limit=20";
        const filtered = "/api/order?storeUuid=s-North&status=CANCELLED&search=sam&startDate=2027-01-01T00%3A00%3A00.000Z&endDate=2027-01-01T23%3A59%3A59.999Z&page=1&limit=20";
        const answer = (orders: object[]) => ok({ orders, pagination: { page: 1, limit: 20, total: orders.length, totalPages: 1 } });
        const { router, calls } = open("/s/s-North/all-orders?status=nonsense", { ...at("MANAGER"), [first]: answer([row("o1", "PENDING")]), [filtered]: answer([]) });
        const shown = await screen.findByRole("row", { name: /N-o1/ });
        expect(shown.textContent).toContain("$12.42");
        await act(() => router.navigate("/s/s-North/all-orders?status=CANCELLED&search=sam&from=2027-01-01&to=2027-01-01"));
        await screen.findByText("No orders match.");
        expect(asked(calls, filtered)).toBe(1);
    });

    it("isn't for a shift supervisor", async () => {
        const { calls } = open("/s/s-North/all-orders", at("SHIFT_SUPERVISOR"));
        expect((await screen.findByRole("alert")).textContent).toContain("You don't have access");
        expect(screen.queryByRole("link", { name: "All orders" })).toBeNull();
        expect(calls.some(({ path }) => path.startsWith("/api/order"))).toBe(false);
    });
});

describe("an order", () => {
    const PAGE = "/s/s-North/orders/o1", ORDER = "/api/order/o1", STATUS = "/api/order/o1/status";

    it("shows what is stored, and moves one step on", async () => {
        const { sent, type } = open(PAGE, { ...at("MANAGER"), [ORDER]: [detail("PAID"), detail("PREPARING", { statusHistory: [] })], [STATUS]: ok({ order: {} }) });
        await screen.findByRole("heading", { name: "N-o1 · Paid" });
        const items = within(screen.getByRole("region", { name: "Items" }));
        for (const text of ["Milk: Oat", "Extra hot", "$0.92", "$12.42"]) expect(items.getByText(text)).toBeTruthy();
        // No line for a charge of nothing, and no stray 0 either
        expect(items.queryByText("Delivery")).toBeNull();
        expect(screen.getByRole("region", { name: "Items" }).textContent).toContain("Subtotal$11.50Tax$0.92Total$12.42");
        expect(within(screen.getByRole("region", { name: "Timeline" })).getByText(/by you/)).toBeTruthy();
        await type.click(press("Start preparing"));
        await screen.findByRole("heading", { name: "N-o1 · Preparing" });
        expect(sent(STATUS)).toEqual([{ status: "PREPARING" }]);
        // Paid at the till: not in the history, still in the timeline
        expect(within(screen.getByRole("region", { name: "Timeline" })).getAllByRole("listitem").map((step) => step.textContent)).toEqual([expect.stringContaining("Placed"), expect.stringContaining("9:31 AM Paid")]);
    });

    it("cancelling a paid one takes a reason and says it refunds", async () => {
        const { sent, type } = open(PAGE, {
            ...at("MANAGER"), [ORDER]: [detail("PAID"), detail("CANCELLED", { refunds: [{ uuid: "r1", status: "REQUESTED", amount: 1242, currency: "USD", requestedAt: timestamp }] })],
            [`${ORDER}/cancel`]: ok({ refundRequested: true }), [refundsAt("orderUuid=o1&limit=100")]: ok({ data: [refund("AUTOMATIC", { amount: 1242 })], nextCursor: null }),
        });
        await type.click(await screen.findByRole("button", { name: "Cancel order…" }));
        expect(screen.getByText(/also requests a refund of what is left: \$12\.42/)).toBeTruthy();
        await type.type(screen.getByLabelText("Reason"), "oops");
        await type.click(press("Cancel and refund"));
        expect(screen.getByText("Use at least 5 characters")).toBeTruthy();
        await type.type(screen.getByLabelText("Reason"), ", a mistake");
        await type.click(press("Cancel and refund"));
        await screen.findByText(/a refund requested/);
        expect(sent(`${ORDER}/cancel`)).toEqual([{ reason: "oops, a mistake" }]);
        await screen.findByText(/There's nothing to do/);
    });

    it("isn't cancelled by surprise when it was paid in the meantime", async () => {
        const { calls, type } = open(PAGE, { ...at("SHIFT_SUPERVISOR"), [ORDER]: detail("PENDING", { payments: [] }), [STATUS]: failed(409, "USE_CANCEL_ENDPOINT") });
        await type.click(await screen.findByRole("button", { name: "Cancel order…" }));
        expect(screen.getByText(/nothing to refund/)).toBeTruthy();
        await type.type(screen.getByLabelText("Reason"), "Left the shop");
        await type.click(press("Cancel order"));
        await screen.findByText(/was paid just now, so it wasn't cancelled/);
        expect(calls.some(({ path }) => path.endsWith("/cancel"))).toBe(false);
    });

    it("leaves cancelling a paid one to managers, and finds nothing of another store", async () => {
        const { router } = open(PAGE, { ...at("SHIFT_SUPERVISOR"), [ORDER]: detail("PAID"), "/api/order/o2": detail("PAID", { storeUuid: "s-South" }) });
        await screen.findByRole("button", { name: "Refund…" });
        expect(screen.queryByRole("button", { name: "Cancel order…" })).toBeNull();
        expect(screen.queryByRole("button", { name: "Show receipt" })).toBeNull();
        await act(() => router.navigate("/s/s-North/orders/o2"));
        await screen.findByText(/no such order at this store/);
    });
});
