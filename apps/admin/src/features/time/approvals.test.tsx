// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { at, ok } from "@/test/orders";

const HOURS = "/api/staff/time-entry/pending/s-North?limit=200", REQUESTS = "/api/staff/approvals/pending/s-North";
const entry = (uuid: string, firstName: string, extra: object = {}) => ({
    uuid, userUuid: `u-${uuid}`, user: { firstName, lastName: "Lee" }, clockInAt: "2027-01-01T09:00:00.000Z", clockOutAt: "2027-01-01T17:00:00.000Z", hoursWorked: 7.5,
    approvalReason: "Clocked in 12 minutes late", conflictReason: null, syncedAt: null, breakEntries: [], shift: null, ...extra,
});
const request = (uuid: string, approvalType: string, requestData: object = {}, requestedBy = "u9") =>
    ({ uuid, approvalType, requestedBy, requester: { firstName: "Cy", lastName: "Lee" }, createdAt: "2027-01-01T18:00:00.000Z", requestData });
const hours = (...entries: object[]) => ok({ entries, total: entries.length });
const requests = (...all: object[]) => ok({ requests: all });
const show = (role: string, entries: Answer | Answer[], all: Answer | Answer[], answers: Parameters<typeof open>[1] = {}) => open("/s/s-North/approvals", { ...at(role), [HOURS]: entries, [REQUESTS]: all, ...answers });
const approve = (uuid: string) => `/api/staff/time-entry/${uuid}/approve`;

describe("hours", () => {
    it("show what is needed to decide, in the store's time", async () => {
        show("SHIFT_SUPERVISOR", hours(entry("e1", "Cy", {
            approvalReason: "Recorded offline at 2027-01-01T09:00:00.000Z, synced at 2027-01-01T12:00:00.000Z", syncedAt: "2027-01-01T12:00:00.000Z",
            breakEntries: [{ uuid: "b1", breakStart: "2027-01-01T12:00:00.000Z", breakEnd: "2027-01-01T12:30:00.000Z", breakType: "UNPAID" }],
        }), entry("e2", "Bo", { syncedAt: "2027-01-01T09:00:20.000Z" })), requests());
        const [, first, second] = await screen.findAllByRole("row");
        expect(first!.textContent).toMatch(/Cy Lee.*9:00.*5:00.*30 min7 h 30 minRecorded offline at Jan 1, 2027, 9:00.*Synced late, Jan 1, 2027, 12:00/);
        expect(first!.textContent).not.toContain("T09:00");
        expect(second!.textContent).not.toContain("Synced late");
    });
    it("are approved one by one, each with its own result, along with the request about them", async () => {
        const { calls, type } = show("MANAGER", [hours(entry("e1", "Cy"), entry("e2", "Bo"), entry("e3", "Di", { userUuid: "u1" }), entry("e4", "Ed", { clockOutAt: null, hoursWorked: null })), hours(entry("e2", "Bo"))],
            [requests(request("r1", "MISSED_CLOCK_OUT", { timeEntryUuid: "e1" })), requests()],
            { [approve("e1")]: ok({}), [approve("e2")]: failed(403, "TIME_ENTRY_SELF_APPROVE"), "/api/staff/approvals/r1/approve": ok({}) });
        expect(await screen.findByText("No other requests are waiting.")).toBeTruthy();
        expect(screen.getByText(/Yours: someone else approves it/)).toBeTruthy();
        expect(press("Approve 0 chosen")).toHaveProperty("disabled", true);
        await type.click(screen.getByLabelText("Choose all"));
        await type.click(press("Approve 2 chosen"));
        const results = within(await screen.findByRole("status", { name: "Results" }));
        expect(results.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([expect.stringMatching(/^Cy Lee, .*: approved$/), expect.stringMatching(/^Bo Lee, .*: not approved. These are your own hours/)]);
        expect(calls.map(({ path }) => path).filter((path) => path.endsWith("/approve"))).toEqual([approve("e1"), "/api/staff/approvals/r1/approve", approve("e2")]);
        expect(screen.getAllByRole("row")).toHaveLength(2);
    });
});

describe("other requests", () => {
    it("a drawer closed without a count takes the count", async () => {
        const SIGN_OFF = "/api/staff/cash-drawer/d1/approve-variance";
        const { sent, type } = show("MANAGER", hours(), [requests(request("r1", "CASH_VARIANCE", { drawerUuid: "d1", expectedCash: 12_050, actualCash: null, reason: "TERMINATION_AUTO_CLOSE" }, "u1")), requests()], { [SIGN_OFF]: ok({ drawer: {} }) });
        expect(await screen.findByText("$120.50 should be in it.")).toBeTruthy();
        await type.click(press("Save the count and close"));
        expect(await screen.findByText(/Enter an amount/)).toBeTruthy();
        await type.type(screen.getByLabelText("Cash in the drawer (USD)"), "118");
        await type.click(press("Save the count and close"));
        expect(await screen.findByText("No other requests are waiting.")).toBeTruthy();
        expect(sent(SIGN_OFF)).toEqual([{ actualCash: 11_800 }]);
    });
    it("a counted one is accepted as it is, by a manager only", async () => {
        const SIGN_OFF = "/api/staff/cash-drawer/d1/approve-variance";
        const short = requests(request("r1", "CASH_VARIANCE", { drawerUuid: "d1", expectedCash: 10_000, actualCash: 9_500, variance: -500 }));
        const { sent, type } = show("MANAGER", hours(), short, { [SIGN_OFF]: failed(409, "DRAWER_NOT_RECONCILING") });
        expect(await screen.findByText("$100.00 should be in it. $95.00 was counted, $5.00 too little.")).toBeTruthy();
        await type.click(press("Accept the difference"));
        expect(await screen.findByText("Someone else already signed off this drawer.")).toBeTruthy();
        expect(sent(SIGN_OFF)).toEqual([{}]);
    });
    it("a supervisor sees what takes a manager, without the buttons", async () => {
        show("SHIFT_SUPERVISOR", hours(), requests(request("r1", "CASH_VARIANCE", { drawerUuid: "d1", expectedCash: 1, actualCash: 2, variance: 1 }), request("r2", "TEMP_PERMISSION", { permissionSlug: "refund.create" })));
        expect(await screen.findAllByText("A manager has to decide on this.")).toHaveLength(2);
        expect(screen.queryByRole("button", { name: /Accept|Approve$|Reject/ })).toBeNull();
    });
    it("answers the rest, except one's own and what the server wouldn't carry out", async () => {
        const { calls, type } = show("MANAGER", hours(), [requests(
            request("r1", "MISSED_CLOCK_OUT", { offlineTimestamp: "2027-01-01T17:00:00.000Z", latitude: 2.04 }), request("r2", "TEMP_PERMISSION", { permissionSlug: "refund.create", validUntilMinutes: 30 }),
            request("r3", "LATE_CLOCK_IN", { timeEntryUuid: "e9" }, "u1"), request("r4", "REFUND", {}),
        ), requests()], { "/api/staff/approvals/r2/reject": failed(409, "APPROVAL_NOT_PENDING"), "/api/staff/approvals/r1/approve": ok({}) });
        expect(await screen.findByText(/No hours were added/)).toBeTruthy();
        expect(screen.getByText("This is yours, so someone else has to decide.")).toBeTruthy();
        expect(screen.getByText("This kind of request can't be answered here.")).toBeTruthy();
        await type.click(press("Reject"));
        expect(await screen.findByText("Someone else already decided on this.")).toBeTruthy();
        await type.click(press("Seen it"));
        await waitFor(() => expect(calls.some(({ path }) => path === "/api/staff/approvals/r1/approve")).toBe(true));
        expect(await screen.findByText("No other requests are waiting.")).toBeTruthy();
    });
});
