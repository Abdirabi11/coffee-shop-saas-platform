// @vitest-environment jsdom
import { act, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { category, group, option, product } from "@/test/menu";
import { at, ok } from "@/test/orders";
import { problemOf, splitAtMidnight, toDraft, toSchedule } from "./schedule";

const id = (end: string) => `00000000-0000-4000-8000-0000000000${end}`;
const N = id("0a"), COFFEE = id("c1"), LATTE = id("d1"), MOCHA = id("d2"), SIZE = id("e1"), MILK = id("e2"), OAT = id("f1");
const MENU = "/api/admin/menu", GROUPS = `${MENU}/option-groups`, LIST = `${GROUPS}/store/${N}`;
const TZ = "America/New_York";
const as = JSON.parse(JSON.stringify(at("MANAGER")).replaceAll("s-North", N).replaceAll('"UTC"', `"${TZ}"`)) as ReturnType<typeof at>;
const store = ok({ data: { uuid: N, name: "North", slug: "n", description: null, city: "X", address: null, latitude: null, longitude: null, timezone: TZ, phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 8, serviceChargeRate: 0, isOpen: true } });
const linked = (...uuids: string[]) => ({ optionGroups: uuids.map((optionGroupUuid) => ({ optionGroupUuid })) });
const menu = (latte: object = {}) => ok({ categories: [category(COFFEE, "Coffee", [product(LATTE, "Latte", latte), product(MOCHA, "Mocha")])] });
const groups = (...all: object[]) => ok({ optionGroups: all });
const show = (path: string, answers: Record<string, Answer | Answer[]>) => open(`/s/${N}/menu${path}`, { ...as, [`/api/store/${N}`]: store, [`${MENU}/categories/${N}`]: menu(), [LIST]: groups(), ...answers });

describe("a schedule", () => {
    const item = { name: "Latte", availableDays: [], timeSlots: null, availableFrom: "2027-03-13T17:00:00.000Z", availableUntil: null };
    it("is sent whole, with days on the store's clock, and keeps a time of day it was given", () => {
        const draft = toDraft(item, TZ);
        expect(draft).toEqual({ days: [], slots: [], from: "2027-03-13", until: "" });
        // The clocks go forward on the 14th
        expect(toSchedule({ ...draft, days: ["MONDAY", "SUNDAY"], until: "2027-03-14" }, item, TZ))
            .toEqual({ availableDays: ["SUNDAY", "MONDAY"], timeSlots: [], availableFrom: "2027-03-13T17:00:00.000Z", availableUntil: "2027-03-15T03:59:59.999Z" });
        expect(toSchedule({ ...draft, from: "2027-03-12" }, item, TZ).availableFrom).toBe("2027-03-12T05:00:00.000Z");
    });
    it("can't go past midnight in one slot, or end before it starts", () => {
        expect([splitAtMidnight({ start: "22:00", end: "02:00" }), splitAtMidnight({ start: "22:00", end: "00:00" })]).toEqual([[{ start: "22:00", end: "23:59" }, { start: "00:00", end: "02:00" }], [{ start: "22:00", end: "23:59" }]]);
        const of = (start: string, end: string) => problemOf({ days: [], slots: [{ start, end }], from: "", until: "" });
        expect([of("22:00", "02:00"), of("", "02:00"), of("02:00", "02:00"), of("02:00", "03:00"), problemOf({ days: [], slots: [], from: "2027-01-02", until: "2027-01-01" })])
            .toEqual([expect.stringContaining("Split"), expect.stringContaining("both"), expect.stringContaining("end after"), undefined, expect.stringContaining("before the first")]);
    });
    it("is set from the menu, splitting a night in two", async () => {
        const PUT = `${MENU}/products/${LATTE}/availability`;
        const { sent, type } = show("", { [PUT]: [failed(503, "MAINTENANCE_MODE"), ok({})] });
        await type.click(await screen.findByRole("button", { name: "Schedule of Latte…" }));
        expect(screen.getByText("within this schedule")).toBeTruthy();
        await type.click(screen.getByLabelText("Friday"));
        await type.click(press("Add a time slot"));
        await type.type(screen.getByLabelText("From"), "22:00");
        await type.type(screen.getByLabelText("Until"), "02:00");
        expect(press("Save schedule")).toHaveProperty("disabled", true);
        await type.click(press("Past midnight: split into 22:00–23:59 and 00:00–02:00"));
        expect(screen.getByText(/sold early on the days ticked/)).toBeTruthy();
        await type.click(press("Save schedule"));
        expect(await screen.findByText(/doing maintenance/)).toBeTruthy();
        await type.click(press("Save schedule"));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(sent(PUT)[1]).toEqual({ availableDays: ["FRIDAY"], timeSlots: [{ start: "22:00", end: "23:59" }, { start: "00:00", end: "02:00" }], availableFrom: null, availableUntil: null });
    });
});

describe("option groups", () => {
    const size = group(SIZE, "Size", [option("o1", "Large", { extraCost: 100 }), option("o2", "Huge", { isActive: false })], { _count: { productLinks: 3 } });
    it("say their rule, who uses them, and when nobody can order", async () => {
        show("/options", { [LIST]: groups(size, group(MILK, "Milk", [option(OAT, "Oat", { isAvailable: false })], { selectionType: "MULTIPLE", maxSelections: 3, _count: { productLinks: 1 } }), group("g", "Extras", [], { selectionType: "QUANTITY", minSelections: 0, maxSelections: null })) });
        const card = (await screen.findByRole("heading", { name: "Size" })).closest("li")!;
        expect(card.textContent).toMatch(/Choose one · Used by 3 products.*Large \+\$1.00.*Huge \(removed\)/);
        expect(screen.getAllByRole("alert").map(({ textContent }) => textContent)).toEqual(["Too few options to choose from: 1 product can't be ordered."]);
        expect(screen.getByText(/Choose 1 to 3 ·/)).toBeTruthy();
        expect(screen.getByText("Choose any number, the same one more than once too · Used by no product yet")).toBeTruthy();
    });

    it("are added and changed with rules that can be met", async () => {
        const { sent, type } = show("/options", { [LIST]: groups(size), [GROUPS]: ok({ optionGroup: { uuid: MILK, name: "Milk" } }), [`${GROUPS}/${SIZE}`]: ok({}) });
        await type.click(await screen.findByRole("button", { name: "Add an option group…" }));
        await type.type(screen.getByLabelText("Name"), "Milk");
        await type.selectOptions(screen.getByLabelText("Customers choose"), "MULTIPLE");
        await type.clear(screen.getByLabelText("At least"));
        await type.type(screen.getByLabelText("At least"), "3");
        await type.type(screen.getByLabelText("At most"), "2");
        await type.click(press("Add group"));
        expect(screen.getByText("Less than the least")).toBeTruthy();
        await type.clear(screen.getByLabelText("At most"));
        await type.click(press("Add group"));
        await waitFor(() => expect(sent(GROUPS)).toEqual([{ storeUuid: N, name: "Milk", selectionType: "MULTIPLE", minSelections: 3, isRequired: true }]));
        await type.click(await screen.findByRole("button", { name: "Edit Size…" }));
        expect(screen.getByText("Used by 3 products.")).toBeTruthy();
        await type.click(screen.getByLabelText("They have to choose"));
        await type.click(press("Save"));
        await type.click(await screen.findByRole("button", { name: "Edit Size…" }));
        await type.click(press("Remove the group"));
        await waitFor(() => expect(sent(`${GROUPS}/${SIZE}`)).toEqual([{ name: "Size", selectionType: "SINGLE", minSelections: 0, maxSelections: 1, isRequired: false }, { isActive: false }]));
    });

    it("have options that are added, sold out and put back", async () => {
        const { sent, type } = show("/options", { [LIST]: groups(size), [`${GROUPS}/${SIZE}/options`]: ok({ option: { uuid: "n", name: "Small" } }), [`${MENU}/options/o1`]: ok({}), [`${MENU}/options/o2`]: ok({}) });
        await type.click(await screen.findByRole("button", { name: "Add an option to Size…" }));
        await type.type(screen.getByLabelText("Name"), "Small");
        await type.clear(screen.getByLabelText("Extra cost (USD)"));
        await type.click(press("Add option"));
        expect(screen.getByText("Enter a price, like 0.50")).toBeTruthy();
        await type.type(screen.getByLabelText("Extra cost (USD)"), "0,5");
        await type.click(press("Add option"));
        await type.click(await screen.findByRole("button", { name: "Large: mark sold out" }));
        await type.click(press("Huge: put back"));
        await waitFor(() => expect(sent(`${MENU}/options/o2`)).toEqual([{ isActive: true }]));
        expect(sent(`${MENU}/options/o1`)).toEqual([{ isAvailable: false }]);
        expect(sent(`${GROUPS}/${SIZE}/options`)).toEqual([{ name: "Small", extraCost: 50, order: 1 }]);
    });

    it("are linked from either side, each tick by itself", async () => {
        const link = `${MENU}/products/${LATTE}/option-groups/${MILK}`, mocha = `${MENU}/products/${MOCHA}/option-groups/${SIZE}`;
        let answer = () => {};
        const { calls, router, sent, type } = show("", { [`${MENU}/categories/${N}`]: [menu(linked(SIZE)), menu(linked(SIZE, MILK))], [LIST]: groups(size, group(MILK, "Milk"), group("old", "Old", [], { isActive: false })), [link]: { body: new Promise((done) => { answer = () => done(ok({}).body); }) }, [mocha]: ok({}) });
        await type.click(await screen.findByRole("button", { name: "Options of Latte…" }));
        const dialog = within(await screen.findByRole("dialog"));
        expect(dialog.getByLabelText("Size")).toHaveProperty("checked", true);
        expect(dialog.queryByLabelText(/Old/)).toBeNull();
        await type.click(dialog.getByLabelText("Milk"));
        expect(dialog.getByLabelText("Milk")).toHaveProperty("checked", true);
        await act(async () => answer());
        await waitFor(() => expect(dialog.getByLabelText("Milk").getAttribute("aria-disabled")).toBe("false"));
        expect(dialog.getByLabelText("Milk")).toHaveProperty("checked", true);
        expect(sent(link)).toEqual([{ displayOrder: 1 }]);
        await type.click(dialog.getByLabelText("Milk"));
        await waitFor(() => expect(calls.filter(({ path }) => path === link)).toHaveLength(2));
        await type.click(press("Close"));
        await router.navigate(`/s/${N}/menu/options`);
        await type.click(await screen.findByRole("button", { name: "Products with Size…" }));
        await type.click(screen.getByLabelText("Mocha"));
        await waitFor(() => expect(sent(mocha)).toEqual([{ displayOrder: 0 }]));
    });
});
