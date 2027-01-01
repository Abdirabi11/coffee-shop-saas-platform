// @vitest-environment jsdom
import { screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { at, ok } from "@/test/orders";
import { addDays, mondayFrom, weekOf } from "./week";

// New York, where the clocks go forward on Sunday 14 March 2027
const N = "00000000-0000-4000-8000-00000000000a", CY = "00000000-0000-4000-8000-0000000000c1", BO = "00000000-0000-4000-8000-0000000000b0";
const MONDAY = "2027-03-08", LAST = "2027-03-01", CREATE = "/api/staff/shifts";
const as = (role: string) => JSON.parse(JSON.stringify(at(role)).replaceAll("s-North", N).replaceAll('"UTC"', '"America/New_York"')) as ReturnType<typeof at>;
const person = (userUuid: string, firstName: string) => ({
    userUuid, firstName, lastName: "Lee", phoneNumber: "+12025550100", email: null, role: "CASHIER", isActive: true, employmentStatus: "ACTIVE", hasPin: true,
    canAccessPOS: true, canOpenDrawer: true, canCloseDrawer: true,
});
const shift = (uuid: string, scheduledStart: string, scheduledEnd: string, extra: object = {}) =>
    ({ uuid, userUuid: CY, firstName: "Cy", lastName: "Lee", role: "CASHIER", scheduledStart, scheduledEnd, status: "SCHEDULED", requiredBreaks: 2, breakDuration: 30, ...extra });
const week = (monday: string, days: Record<number, object[]> = {}) => Object.fromEntries(weekOf(monday).flatMap((date, i) => [
    [`/api/staff/shifts/store/${N}?date=${date}`, ok({ shifts: days[i] ?? [] })],
    [`/api/staff/shifts/coverage/${N}?date=${date}`, ok({ coverage: { morning: days[i] ?? [], afternoon: [], evening: [] } })],
]));
const show = (role: string, answers: Record<string, Answer | Answer[]>) => open(`/s/${N}/shifts?week=${MONDAY}`, {
    ...as(role), [`/api/staff/store/${N}?includeInactive=false`]: ok({ staff: [person(CY, "Cy"), person(BO, "Bo")] }), [`/api/staff/time-entry/active/${N}`]: ok({ entries: [] }), ...week(MONDAY), ...answers,
});

describe("the week", () => {
    it("starts on a Monday, and a bad one in the address is this week", () => {
        expect([mondayFrom("2027-03-14", "UTC"), mondayFrom("2027-03-08", "UTC"), addDays("2027-02-28", 1)]).toEqual([MONDAY, MONDAY, LAST]);
        for (const bad of ["2027-02-31", "2027-13-01", "soon"]) expect(mondayFrom(bad, "UTC")).toBe(mondayFrom(null, "UTC"));
    });

    it("is on the store's clock, with who has left and the day the clocks change", async () => {
        show("SHIFT_SUPERVISOR", week(MONDAY, { 6: [shift("s1", "2027-03-14T12:00:00.000Z", "2027-03-14T20:00:00.000Z"), shift("s2", "2027-03-15T02:00:00.000Z", "2027-03-15T10:00:00.000Z", { userUuid: "gone", firstName: "Ed", role: "BARISTA", status: "NO_SHOW" })] }));
        const row = (await screen.findByRole("rowheader", { name: /^Cy Lee/ })).closest("tr")!;
        expect(within(row).getAllByRole("cell")[6]!.textContent).toBe("08:00–16:00");
        expect(screen.getByRole("rowheader", { name: /^Ed Lee/ }).closest("tr")!.textContent).toMatch(/No longer works here22:00–06:00 \+1Didn't come/);
        expect(screen.getByRole("columnheader", { name: /14/ }).textContent).toContain("Clocks change: 23 hours");
        expect((await screen.findByRole("cell", { name: "2" })).closest("tr")!.textContent).toBe("Start 06:00 to 14:000000002");
        // A supervisor sees the plan and doesn't change it
        for (const name of [/^Add a shift/, /change$/, /Copy last week/]) expect(screen.queryByRole("button", { name })).toBeNull();
    });
});

describe("a shift", () => {
    it("is added by the store's clock, and a time that is skipped isn't sent", async () => {
        const { sent, type } = show("MANAGER", { [CREATE]: [failed(409, "SHIFT_CONFLICT"), ok({ shift: {} })] });
        await type.click(await screen.findByRole("button", { name: /^Add a shift for Cy Lee, Sunday/ }));
        await type.type(screen.getByLabelText("From"), "02:30");
        await type.type(screen.getByLabelText("To"), "16:00");
        await type.click(press("Add shift"));
        expect(screen.getByText(/There is no 02:30 that night/)).toBeTruthy();
        expect(sent(CREATE)).toEqual([]);
        await type.clear(screen.getByLabelText("From"));
        await type.type(screen.getByLabelText("From"), "22:00");
        expect(screen.getByText(/18 h, ending the next day/)).toBeTruthy();
        await type.clear(screen.getByLabelText("From"));
        await type.type(screen.getByLabelText("From"), "08:00");
        await type.click(press("Add shift"));
        expect(await screen.findByText(/already have a shift at that time/)).toBeTruthy();
        expect(sent(CREATE)).toEqual([{ storeUuid: N, userUuid: CY, role: "CASHIER", scheduledStart: "2027-03-14T12:00:00.000Z", scheduledEnd: "2027-03-14T20:00:00.000Z" }]);
        await type.click(press("Add shift"));
        await screen.findByRole("button", { name: /^Add a shift for Cy Lee, Sunday/ });
        expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("is changed, sending only what changed, or cancelled after asking", async () => {
        const { calls, sent, type } = show("MANAGER", { ...week(MONDAY, { 0: [shift("s1", "2027-03-08T13:00:00.000Z", "2027-03-08T21:00:00.000Z")] }), [`${CREATE}/s1`]: ok({}) });
        const edit = { name: /^Cy Lee, Monday.*08:00–16:00: change$/ };
        await type.click(await screen.findByRole("button", edit));
        await type.selectOptions(screen.getByLabelText("Works as"), "BARISTA");
        await type.click(press("Save"));
        await type.click(await screen.findByRole("button", edit));
        expect(sent(`${CREATE}/s1`)).toEqual([{ role: "BARISTA" }]);
        await type.click(press("Cancel this shift…"));
        expect(calls.filter(({ path }) => path === `${CREATE}/s1`)).toHaveLength(1);
        await type.click(press("Yes, cancel the shift"));
        await screen.findByRole("button", edit);
        expect(calls.filter(({ path }) => path === `${CREATE}/s1`)).toHaveLength(2);
    });
});

it("last week is copied at the same times of day, each with its own result", async () => {
    const { sent, type } = show("MANAGER", {
        ...week(LAST, {
            0: [shift("a", "2027-03-01T13:00:00.000Z", "2027-03-01T21:00:00.000Z")],
            5: [shift("b", "2027-03-07T03:00:00.000Z", "2027-03-07T11:00:00.000Z")], // 22:00 to 06:00
            6: [shift("c", "2027-03-07T07:30:00.000Z", "2027-03-07T15:00:00.000Z", { userUuid: BO, firstName: "Bo" }), shift("d", "2027-03-07T13:00:00.000Z", "2027-03-07T21:00:00.000Z")], // 02:30, and 08:00
        }),
        [CREATE]: [failed(409, "SHIFT_CONFLICT"), ok({ shift: {} })],
    });
    await type.click(await screen.findByRole("button", { name: "Copy last week…" }));
    await type.click(await screen.findByRole("button", { name: "Copy 4 shifts" }));
    const results = within(await screen.findByRole("status", { name: "Results" }));
    expect(results.getByText("2 of 4 copied.")).toBeTruthy();
    expect(results.getAllByRole("listitem").map(({ textContent }) => textContent)).toEqual([
        expect.stringMatching(/^Cy Lee, Mar 8.*not copied. They already have a shift/), expect.stringMatching(/^Cy Lee, Mar 13.*: copied$/),
        expect.stringMatching(/^Bo Lee, as on Mar 7.*not copied. There is no 02:30 that night/), expect.stringMatching(/^Cy Lee, Mar 14.*: copied$/),
    ]);
    expect((sent(CREATE) as Array<Record<string, string>>).map(({ scheduledStart, scheduledEnd }) => [scheduledStart, scheduledEnd])).toEqual([
        ["2027-03-08T13:00:00.000Z", "2027-03-08T21:00:00.000Z"], ["2027-03-14T03:00:00.000Z", "2027-03-14T10:00:00.000Z"], ["2027-03-14T12:00:00.000Z", "2027-03-14T20:00:00.000Z"],
    ]);
});
