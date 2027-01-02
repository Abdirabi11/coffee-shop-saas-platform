// @vitest-environment jsdom
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { category, product } from "@/test/menu";
import { at, ok } from "@/test/orders";
import { freeSlug, inOrder, statusOf } from "./status";

const id = (end: string) => `00000000-0000-4000-8000-0000000000${end}`;
const N = id("0a"), COFFEE = id("c1"), TEA = id("c2"), FOOD = id("c3"), LATTE = id("d1"), MOCHA = id("d2");
const LIST = `/api/admin/menu/categories/${N}`, ADD = "/api/admin/menu/categories", ORDER = `${ADD}/reorder`, PRODUCTS = "/api/admin/menu/products";
const as = (role: string) => JSON.parse(JSON.stringify(at(role)).replaceAll("s-North", N)) as ReturnType<typeof at>;
const store = ok({ data: { uuid: N, name: "North", slug: "n", description: null, city: "X", address: null, latitude: null, longitude: null, timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 8, serviceChargeRate: 0, isOpen: true } });
const latte = (extra: object = {}) => product(LATTE, "Latte", { description: "With milk", sku: "LAT", tags: ["hot"], ...extra });
const menu = (products: object[] = [latte()], ...others: object[]) => ok({ categories: [category(COFFEE, "Coffee", products), ...(others.length ? others : [category(TEA, "Tea", [], { order: 1 }), category(FOOD, "Food", [], { order: 2 })])] });
const show = (list: Answer | Answer[], answers: Record<string, Answer | Answer[]> = {}, role = "MANAGER") => open(`/s/${N}/menu`, { ...as(role), [`/api/store/${N}`]: store, [LIST]: list, [`/api/admin/menu/option-groups/store/${N}`]: ok({ optionGroups: [] }), ...answers });
const names = () => within(screen.getByRole("region", { name: "Categories" })).getAllByRole("listitem").map((item) => item.querySelector("button")!.textContent);

it("says why a product can't be sold: its own reason first, then the category's", () => {
    const noon = Date.parse("2027-01-01T12:00:00Z"); // a Friday; 15:00 in Mogadishu
    const all = category(COFFEE, "Coffee"), one = (extra: object) => product(LATTE, "Latte", extra);
    const of = (extra: object, whole: object = {}) => statusOf(one(extra), { ...all, ...whole }, noon, "Africa/Mogadishu");
    expect([of({}), of({ isActive: false, isAvailable: false }), of({ isAvailable: false }, { isActive: false })]).toEqual([null, "Hidden", "Sold out"]);
    expect([of({}, { isActive: false }), of({ timeSlots: [{ start: "11:00", end: "14:00" }] }), of({ timeSlots: [{ start: "14:30", end: "16:00" }] }), of({}, { availableDays: ["MONDAY"] })])
        .toEqual(["Hidden (whole category)", "Outside its schedule", null, "Outside its schedule (whole category)"]);
});

it("gives every category a slug of its own", () => {
    expect([freeSlug("Hot & Cold", []), freeSlug("قهوة", []), freeSlug("شاي", ["category", "category-2"])]).toEqual(["hot-cold", "category", "category-3"]);
});

it("keeps products with the same place from jumping about", () => {
    const list = [product("1", "Mocha"), product("2", "Latte"), product("3", "Zebra", { order: -1 })];
    expect([inOrder(list), inOrder([...list].reverse())].map((sorted) => sorted.map(({ name }) => name))).toEqual(Array(2).fill(["Zebra", "Latte", "Mocha"]));
});

it("is for managers", async () => {
    const { calls } = show(menu(), {}, "SHIFT_SUPERVISOR");
    expect(await screen.findByText(/You don't have access/)).toBeTruthy();
    expect(calls.some(({ path }) => path === LIST)).toBe(false);
});

it("a product is sold out and back with one tap", async () => {
    const { sent, type } = show([menu([latte({ trackInventory: true })]), menu([latte({ isAvailable: false })])], { [`${PRODUCTS}/${LATTE}`]: [failed(503, "MAINTENANCE_MODE"), ok({})] });
    expect((await screen.findByText("On sale")).closest("li")!.textContent).toContain("$4.50 · Stock is counted");
    await type.click(press("Latte: mark sold out"));
    expect(await screen.findByText(/doing maintenance/)).toBeTruthy();
    await type.click(press("Latte: mark sold out"));
    expect(await screen.findByRole("button", { name: "Latte: put back on sale" })).toBeTruthy();
    expect(sent(`${PRODUCTS}/${LATTE}`)).toEqual([{ isAvailable: false }, { isAvailable: false }]);
});

describe("categories", () => {
    it("move at once, every one of them sent, and back when the server refuses", async () => {
        let refuse: (answer: unknown) => void = () => {};
        const { sent, type } = show(menu(), { [ORDER]: [{ status: 400, body: new Promise((done) => { refuse = done; }) }, ok({})] });
        await type.click(await screen.findByRole("button", { name: "Move Coffee down" }));
        expect(names()).toEqual(["Tea", "Coffee", "Food"]);
        expect(document.activeElement).toBe(press("Move Coffee down"));
        expect(screen.getByText("Coffee is now 2 of 3")).toBeTruthy();
        await act(async () => refuse(failed(400, "CATEGORY_ORDER_MISMATCH").body));
        expect(await screen.findByText(/Someone else added or deleted a category/)).toBeTruthy();
        expect(names()).toEqual(["Coffee", "Tea", "Food"]);
        const rows = within(screen.getByRole("region", { name: "Categories" })).getAllByRole("listitem");
        fireEvent.dragStart(rows[2]!);
        fireEvent.drop(rows[0]!);
        await waitFor(() => expect(sent(ORDER)).toEqual([{ storeUuid: N, categoryUuids: [TEA, COFFEE, FOOD] }, { storeUuid: N, categoryUuids: [FOOD, COFFEE, TEA] }]));
    });

    it("are added at the end and opened, and deleted only when empty", async () => {
        const { calls, sent, type } = show([menu(), menu(undefined, category(TEA, "Tea"))], { [ADD]: [failed(400, "DUPLICATE_CATEGORY"), ok({ category: { uuid: TEA, name: "Tea" } })], [`${ADD}/${TEA}`]: ok({}) });
        await type.click(await screen.findByRole("button", { name: "Edit category…" }));
        expect(screen.getByText(/Only an empty category can be deleted. Move its 1 product/)).toBeTruthy();
        await type.click(press("Close"));
        await type.click(press("Add a category…"));
        await type.type(screen.getByLabelText("Name"), " Tea ");
        await type.click(press("Add category"));
        expect(await screen.findByText(/already a category with this name/)).toBeTruthy();
        await type.click(press("Add category"));
        await screen.findByRole("region", { name: "Tea" });
        expect(sent(ADD)[1]).toEqual({ storeUuid: N, name: "Tea", slug: "tea-2", order: 3 });
        await type.click(press("Edit category…"));
        await type.click(press("Delete this category…"));
        expect(calls.some(({ path }) => path === `${ADD}/${TEA}`)).toBe(false);
        await type.click(press("Yes, delete Tea"));
        await waitFor(() => expect(calls.some(({ path }) => path === `${ADD}/${TEA}`)).toBe(true));
    });
});

describe("the editor", () => {
    it("adds a product, with the price after tax as a hint", async () => {
        const { sent, type } = show([menu(), menu([latte(), product(MOCHA, "Mocha")])], { [PRODUCTS]: [failed(403, "PLAN_LIMIT_REACHED"), ok({ product: { uuid: MOCHA, name: "Mocha", basePrice: 500 } })] });
        await type.click(await screen.findByRole("button", { name: "Add a product…" }));
        await type.click(press("Add product"));
        expect(await screen.findByText("Enter a price, like 4.50")).toBeTruthy();
        await type.type(screen.getByLabelText("Name"), "Mocha");
        await type.type(screen.getByLabelText("Price (USD)"), "5");
        expect(screen.getByText("About $5.40 with 8% tax")).toBeTruthy();
        await type.type(screen.getByLabelText("Tags"), "hot, , sweet,hot");
        await type.click(press("Add product"));
        expect(await screen.findByText(/plan has no room/)).toBeTruthy();
        await type.click(press("Add product"));
        expect(await screen.findByRole("button", { name: "Mocha" })).toBeTruthy();
        expect(sent(PRODUCTS)[1]).toEqual({ storeUuid: N, categoryUuid: COFFEE, name: "Mocha", basePrice: 500, description: null, imageUrl: null, sku: null, tags: ["hot", "sweet"], preparationTime: null, calories: null, isActive: true, isFeatured: false });
    });

    it("sends only what changed, also when someone else changed the rest", async () => {
        const { api, sent, type } = show([menu(), menu([latte({ basePrice: 475, updatedAt: "2027-01-01T10:00:00.000Z" })])], { [`${PRODUCTS}/${LATTE}`]: [failed(400, "DUPLICATE_PRODUCT"), ok({})] });
        await type.click(await screen.findByRole("button", { name: "Latte" }));
        expect(press("Save")).toHaveProperty("disabled", true);
        await type.clear(screen.getByLabelText("SKU"));
        await type.selectOptions(screen.getByLabelText("Category"), "Tea");
        await act(() => api.queries.refetchQueries());
        expect(await screen.findByText(/Updated elsewhere/)).toBeTruthy();
        expect(screen.getByLabelText("Price (USD)")).toHaveProperty("value", "4.50");
        await type.click(press("Save"));
        expect(await screen.findByText(/has this SKU/)).toBeTruthy();
        await type.click(press("Save"));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect(sent(`${PRODUCTS}/${LATTE}`)).toEqual(Array(2).fill({ sku: null, categoryUuid: TEA }));
    });

    it("asks before changes are lost, by closing or by going back", async () => {
        const { router, sent, type } = show(menu());
        await type.click(await screen.findByRole("button", { name: "Latte" }));
        await type.type(screen.getByLabelText("Description"), "!");
        await type.keyboard("{Escape}");
        expect(screen.getByRole("dialog")).toBeTruthy();
        await type.click(press("Close"));
        await type.click(press("Keep editing"));
        expect(screen.getByLabelText("Description")).toHaveProperty("value", "With milk!");
        await act(() => router.navigate(`/s/${N}/staff`));
        expect(router.state.location.pathname).toBe(`/s/${N}/menu`);
        await type.click(press("Leave without saving"));
        await waitFor(() => expect(router.state.location.pathname).toBe(`/s/${N}/staff`));
        expect(sent(`${PRODUCTS}/${LATTE}`)).toEqual([]);
    });
});
