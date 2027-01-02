// @vitest-environment jsdom
import { screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { type Answer, failed, open, press } from "@/test/open-app";
import { category, product } from "@/test/menu";
import { at, ok } from "@/test/orders";
import { newPrice, type Way } from "./prices";

const id = (end: string) => `00000000-0000-4000-8000-0000000000${end}`;
const N = id("0a"), COFFEE = id("c1"), TEA = id("c2"), LATTE = id("d1"), MOCHA = id("d2"), GREEN = id("d3");
const MENU = "/api/admin/menu", LIST = `${MENU}/categories/${N}`, PRICES = `${MENU}/products/bulk/prices`, STOCK = `${MENU}/products/bulk/availability`, SIGN = `${MENU}/uploads/signature`;
const as = JSON.parse(JSON.stringify(at("MANAGER")).replaceAll("s-North", N)) as ReturnType<typeof at>;
const store = ok({ data: { uuid: N, name: "North", slug: "n", description: null, city: "X", address: null, latitude: null, longitude: null, timezone: "UTC", phone: null, email: null, currency: "USD", status: "ACTIVE", taxRate: 8, serviceChargeRate: 0, isOpen: true } });
const menu = (latte = 435) => ok({ categories: [category(COFFEE, "Coffee", [product(LATTE, "Latte", { basePrice: latte }), product(MOCHA, "Mocha", { basePrice: 500 })]), category(TEA, "Tea", [product(GREEN, "Green tea", { basePrice: 300 })], { order: 1 })] });
const show = (answers: Record<string, Answer | Answer[]>) => open(`/s/${N}/menu`, { ...as, [`/api/store/${N}`]: store, [LIST]: menu(), [`${MENU}/option-groups/store/${N}`]: ok({ optionGroups: [] }), ...answers });

it("works out new prices in whole cents, and shows what was rounded", () => {
    const of = (price: number, way: Way, typed: string) => newPrice(price, way, typed);
    expect([of(450, "SET", "5"), of(450, "UP", "0.25"), of(450, "DOWN", "4,50"), of(450, "DOWN", "4.51"), of(450, "UP", ""), of(450, "UP", "x")]).toEqual([{ price: 500 }, { price: 475 }, { price: 0 }, null, null, null]);
    expect([of(450, "UP_PERCENT", "10"), of(435, "UP_PERCENT", "10"), of(333, "DOWN_PERCENT", "12.5"), of(5, "DOWN_PERCENT", "50"), of(450, "DOWN_PERCENT", "100"), of(450, "DOWN_PERCENT", "101")])
        .toEqual([{ price: 495 }, { price: 479, exact: "4.785" }, { price: 291, exact: "2.91375" }, { price: 3, exact: "0.025" }, { price: 0 }, null]);
});

describe("chosen products", () => {
    it("get new prices after a preview; trying again doesn't raise them twice", async () => {
        const { api, sent, type } = show({ [LIST]: [menu(), menu(479)], [PRICES]: [failed(503, "MAINTENANCE_MODE"), ok({ results: [{ productUuid: LATTE, success: true }, { productUuid: GREEN, success: false, error: "PRODUCT_NOT_FOUND" }] })] });
        await type.click(await screen.findByLabelText("Choose Latte"));
        await type.click(press("Tea"));
        await type.click(screen.getByLabelText("Choose all in Tea"));
        expect(screen.getByText("2 chosen")).toBeTruthy();
        await type.click(press("Change prices…"));
        await type.type(screen.getByLabelText("Percent"), "10");
        expect(screen.getAllByRole("row").map(({ textContent }) => textContent)).toEqual(["ProductNowNew", "Latte$4.35$4.79rounded from 4.785", "Green tea$3.00$3.30"]);
        expect(sent(PRICES)).toEqual([]);
        await type.click(press("Change 2 prices"));
        expect(await screen.findByText(/doing maintenance/)).toBeTruthy();
        await api.queries.refetchQueries(); // it had got through after all
        await type.click(press("Change 2 prices"));
        expect(await screen.findByText(/^Not changed: Green tea/)).toBeTruthy();
        expect(screen.getByText("1 of 2 changed.")).toBeTruthy();
        expect(sent(PRICES)).toEqual(Array(2).fill({ storeUuid: N, updates: [{ productUuid: LATTE, newPrice: 479 }, { productUuid: GREEN, newPrice: 330 }] }));
    });

    it("can't go below nothing, and are sold out together", async () => {
        const { sent, type } = show({ [STOCK]: ok({}) });
        await type.click(await screen.findByLabelText("Choose all in Coffee"));
        await type.click(press("Change prices…"));
        await type.selectOptions(screen.getByLabelText("Change"), "DOWN");
        await type.type(screen.getByLabelText("Amount (USD)"), "4.50");
        expect(screen.getByText("Not for every product")).toBeTruthy();
        expect(press("Change 1 price")).toHaveProperty("disabled", true);
        await type.click(press("Close"));
        await type.click(press("Mark all sold out"));
        await waitFor(() => expect(sent(STOCK)).toEqual([{ storeUuid: N, productUuids: [LATTE, MOCHA], isAvailable: false }]));
        await type.click(press("Choose none"));
        expect(screen.queryByRole("region", { name: "Chosen products" })).toBeNull();
    });
});

describe("an image", () => {
    const URL = "https://res.cloudinary.com/demo/image/upload/v1/x.png";
    const png = (bytes = 10, type = "image/png") => new File([new Uint8Array(bytes)], "a.png", { type });
    const signed = ok({ data: { cloudName: "demo", apiKey: "k", timestamp: 1, publicId: "p", signature: "s", restrictions: {} } });
    const cloudinary = () => {
        const uploads: Array<{ progress: (loaded: number) => void; done: () => void }> = [];
        vi.stubGlobal("XMLHttpRequest", class {
            upload: { onprogress?: (event: object) => void } = {}; onload = () => {}; onabort = () => {}; status = 200; responseText = JSON.stringify({ secure_url: URL });
            open() {}
            send() { uploads.push({ progress: (loaded) => this.upload.onprogress?.({ lengthComputable: true, loaded, total: 100 }), done: () => this.onload() }); }
            abort() { this.onabort(); }
        });
        return uploads;
    };

    it("is uploaded, then saved with the product; a failed save keeps it", async () => {
        const uploads = cloudinary(), PATCH = `${MENU}/products/${LATTE}`;
        const { sent, type } = show({ [SIGN]: signed, [PATCH]: [failed(503, "MAINTENANCE_MODE"), ok({})] });
        await type.click(await screen.findByRole("button", { name: "Latte" }));
        await type.upload(screen.getByLabelText("Image"), png(5 * 1024 * 1024 + 1));
        expect(screen.getByText(/at most 5 MB/)).toBeTruthy();
        expect(sent(SIGN)).toEqual([]);
        await type.upload(screen.getByLabelText("Image"), png());
        await waitFor(() => expect(uploads).toHaveLength(1));
        uploads[0]!.progress(40);
        await waitFor(() => expect(screen.getByRole("progressbar", { name: "Uploading" })).toHaveProperty("value", 40));
        expect(press("Save")).toHaveProperty("disabled", true);
        uploads[0]!.done();
        await screen.findByRole("button", { name: "Remove the image" });
        await type.click(press("Save"));
        expect(await screen.findByText(/doing maintenance/)).toBeTruthy();
        await type.click(press("Save"));
        await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
        expect([uploads.length, sent(PATCH)]).toEqual([1, Array(2).fill({ imageUrl: URL })]);
    });

    it("can be stopped, and is saved by itself for a category", async () => {
        const uploads = cloudinary(), PATCH = `${MENU}/categories/${COFFEE}`;
        const { sent, type } = show({ [SIGN]: signed, [PATCH]: ok({}) });
        await type.click(await screen.findByRole("button", { name: "Edit category…" }));
        await type.upload(screen.getByLabelText("Image"), png());
        await type.click(await screen.findByRole("button", { name: "Stop" }));
        await waitFor(() => expect(screen.queryByRole("progressbar")).toBeNull());
        expect(within(screen.getByRole("dialog")).queryByRole("alert")).toBeNull();
        await type.upload(screen.getByLabelText("Image"), png());
        await waitFor(() => expect(uploads.length).toBeGreaterThan(0));
        uploads.at(-1)!.done();
        await type.click(await screen.findByRole("button", { name: "Save the image" }));
        await waitFor(() => expect(sent(PATCH)).toEqual([{ imageUrl: URL }]));
    });

    it("isn't offered any more once the server says it can't store any", async () => {
        const { type } = show({ [SIGN]: failed(503, "UPLOADS_NOT_CONFIGURED") });
        await type.click(await screen.findByRole("button", { name: "Latte" }));
        await type.upload(screen.getByLabelText("Image"), png());
        expect(await screen.findByText(/this server has no image storage/)).toBeTruthy();
        expect(screen.queryByLabelText("Image")).toBeNull();
        await type.click(press("Close"));
        await type.click(press("Mocha"));
        expect(screen.queryByLabelText("Image")).toBeNull();
    });
});
