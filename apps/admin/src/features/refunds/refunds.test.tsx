// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { failed, open, press } from "@/test/open-app";
import { at, detail, drawers, HISTORY, ok, refund, refundsAt } from "@/test/orders";
import { refundState } from "./left";

const REFUNDS = "/api/financial/refunds";
const ORDER = "/api/order/o1";
const some = (status: string, amount: number) => ({ uuid: `r-${status}`, status, amount, currency: "USD", requestedAt: "2027-01-01T10:00:00.000Z" });

async function dialog(role: string, answers: Parameters<typeof open>[1]) {
    const app = open("/s/s-North/orders/o1", { ...at(role), [ORDER]: detail("COMPLETED", { refunds: [some("COMPLETED", 200), some("REJECTED", 900)] }), [refundsAt("orderUuid=o1&limit=100")]: ok({ data: [], nextCursor: null }), ...answers });
    await app.type.click(await screen.findByRole("button", { name: "Refund…" }));
    return app;
}
const keys = (calls: Array<{ path: string; key: string | undefined }>) => calls.filter(({ path }) => path === REFUNDS).map(({ key }) => key);

describe("what is left", () => {
    it("is what was paid, less what is refunded or on its way", () => {
        const { order } = detail("COMPLETED", { refunds: [some("COMPLETED", 200), some("PENDING_APPROVAL", 300), some("FAILED", 400)] }).body as unknown as { order: Parameters<typeof refundState>[0] };
        expect(refundState(order)).toEqual({ committed: 500, left: 742 });
        expect(refundState({ ...order, payments: [{ ...order.payments[0]!, status: "VOIDED" }] }).left).toBe(0);
    });
});

describe("asking for a refund", () => {
    it("starts at what is left, then pays it out of an open drawer", async () => {
        const PAY = "/api/cashier/refunds/r1/pay-cash";
        const { sent, type } = await dialog("SHIFT_SUPERVISOR", { [REFUNDS]: ok({ data: refund("PAY_CASH", { amount: 1042 }) }), [HISTORY]: drawers, [PAY]: ok({ data: {} }) });
        expect(screen.getByText("$2.00")).toBeTruthy();
        const amount = screen.getByLabelText<HTMLInputElement>("Amount (USD)");
        expect(amount.value).toBe("10.42");
        await type.clear(amount);
        await type.type(amount, "10.43");
        await type.click(press("Request refund"));
        expect(await screen.findByText("At most $10.42 is left")).toBeTruthy();
        expect(screen.getByText("Use at least 5 characters")).toBeTruthy();
        await type.clear(amount);
        await type.type(amount, "10.42");
        await type.type(screen.getByLabelText("Reason"), "Wrong drink");
        await type.click(press("Request refund"));
        await type.click(await screen.findByRole("button", { name: "I paid $10.42 in cash" }));
        await screen.findByText("$10.42 paid back in cash.");
        expect(sent(REFUNDS)).toEqual([{ orderUuid: "o1", amount: 1042, reason: "Wrong drink" }]);
        expect(sent(PAY)).toEqual([{ drawerUuid: "d1" }]);
    });

    it("sends the same refund with the same key when it doesn't know what came of it", async () => {
        const { calls, sent, type } = await dialog("MANAGER", { [REFUNDS]: [failed(503, "UPSTREAM_ERROR"), ok({ data: refund("AUTOMATIC") })] });
        await type.type(screen.getByLabelText("Reason"), "Wrong drink");
        await type.click(press("Request refund"));
        await screen.findByText(/We don't know whether the refund was made/);
        expect(screen.getByLabelText<HTMLInputElement>("Amount (USD)").readOnly).toBe(true);
        await type.keyboard("{Escape}");
        await type.click(press("Try again"));
        await screen.findByText(/requested\./);
        const [first, second] = keys(calls);
        expect(first).toBeTruthy();
        expect(second).toBe(first);
        expect(sent(REFUNDS)[1]).toEqual(sent(REFUNDS)[0]);
    });

    it("is a new one after the server refused", async () => {
        const { calls, type } = await dialog("MANAGER", { [REFUNDS]: [failed(409, "REFUND_AMOUNT_EXCEEDS_LIMIT"), ok({ data: refund("KEY_ON_TERMINAL") })], "/api/cashier/refunds/r1/mark-card-refunded": ok({ data: {} }) });
        await type.type(screen.getByLabelText("Reason"), "Wrong drink");
        await type.click(press("Request refund"));
        await screen.findByText(/more than what is left/);
        expect(screen.getByLabelText<HTMLInputElement>("Amount (USD)").readOnly).toBe(false);
        await type.click(press("Request refund"));
        await type.click(await screen.findByRole("button", { name: "The reader refunded $10.00" }));
        await screen.findByText("$10.00 paid back on the card reader.");
        const [first, second] = keys(calls);
        expect(second).not.toBe(first);
    });
});

describe("the queue", () => {
    const WAITING = refundsAt("status=PENDING_APPROVAL&limit=100"), UNPAID = refundsAt("status=REQUESTED&limit=100");
    const none = ok({ data: [], nextCursor: null });

    it("doesn't offer to approve one's own, and says so when the server does", async () => {
        const list = ok({ data: [refund("AWAITING_APPROVAL", { uuid: "mine", requestedBy: "u1", reason: "Mine here" }), refund("AWAITING_APPROVAL")], nextCursor: null });
        const { type } = open("/s/s-North/refunds", { ...at("MANAGER"), [WAITING]: list, [UNPAID]: none, [`${REFUNDS}/r1/approve`]: failed(403, "REFUND_SELF_APPROVAL_NOT_ALLOWED") });
        const own = (await screen.findByText(/Mine here/)).closest("li")!;
        expect(within(own).queryByRole("button", { name: "Approve" })).toBeNull();
        expect(within(own).getByRole("button", { name: "Withdraw" })).toBeTruthy();
        await type.click(press("Approve"));
        expect((await screen.findByRole("alert")).textContent).toContain("someone else has to approve it");
    });

    it("moves an approved one on to being paid back", async () => {
        const { type } = open("/s/s-North/refunds", {
            ...at("MANAGER"), [WAITING]: [ok({ data: [refund("AWAITING_APPROVAL")], nextCursor: null }), none], [UNPAID]: [none, ok({ data: [refund("PAY_CASH")], nextCursor: null })],
            [`${REFUNDS}/r1/approve`]: ok({ data: refund("PAY_CASH") }), [HISTORY]: drawers,
        });
        await type.click(await screen.findByRole("button", { name: "Approve" }));
        const unpaid = within(screen.getByRole("region", { name: "Waiting to be paid back" }));
        await unpaid.findByRole("button", { name: "I paid $10.00 in cash" });
        await waitFor(() => expect(within(screen.getByRole("region", { name: "Waiting for approval" })).getByText("None.")).toBeTruthy());
    });
});
