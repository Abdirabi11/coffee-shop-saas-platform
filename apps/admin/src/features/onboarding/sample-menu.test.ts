import { type ApiClient, ApiError, endpoints, NetworkError } from "@coffee-shop/api-client";
import { describe, expect, it } from "vitest";
import { addToMenu, SAMPLE_MENU, sampleUnfinished, type WantedMenu } from "./sample-menu";

const { menu } = endpoints;
type Product = { uuid: string; name: string; sku?: string; groups: string[] };

// A store's menu with the server's own rules: category names and skus are
// unique, product names and links aren't. `cut` is the change at which the
// connection goes, before or after it is made.
function server() {
    const categories: Array<{ uuid: string; name: string; isActive: boolean; products: Product[] }> = [];
    const groups: Array<{ uuid: string; name: string; isActive: boolean; options: Array<{ uuid: string; name: string; extraCost: number }> }> = [];
    const products = () => categories.flatMap((category) => category.products);
    let ids = 0;
    let changes = 0;
    const state = { cut: undefined as { at: number; made: boolean } | undefined, changes: () => changes };
    const duplicate = (code: string) => new ApiError({ status: 400, code, message: code });

    function change(def: unknown, params: Record<string, string>, body: { name: string; categoryUuid: string; sku?: string; extraCost: number }) {
        const made = { uuid: `id-${ids++}`, name: body?.name };
        switch (def) {
            case menu.createCategory:
                if (categories.some(({ name }) => name === body.name)) throw duplicate("DUPLICATE_CATEGORY");
                categories.push({ ...made, isActive: true, products: [] });
                return made;
            case menu.createProduct:
                if (body.sku && products().some(({ sku }) => sku === body.sku)) throw duplicate("DUPLICATE_PRODUCT");
                categories.find(({ uuid }) => uuid === body.categoryUuid)!.products.push({ ...made, sku: body.sku, groups: [] });
                return made;
            case menu.createOptionGroup:
                groups.push({ ...made, isActive: true, options: [] });
                return made;
            case menu.addOption:
                groups.find(({ uuid }) => uuid === params.groupUuid)!.options.push({ ...made, extraCost: body.extraCost });
                return made;
            case menu.linkOptionGroup:
                return void products().find(({ uuid }) => uuid === params.productUuid)!.groups.push(params.groupUuid!);
        }
        throw new Error("no such endpoint");
    }
    const optionGroups = () => groups.map((group) => ({ ...group, productCount: products().flatMap((p) => p.groups).filter((uuid) => uuid === group.uuid).length }));
    const client = {
        async request(def: { method: string }, { params, body }: never) {
            if (def === menu.categories) return structuredClone(categories);
            if (def === menu.optionGroups) return structuredClone(optionGroups());
            if (def === menu.preview) return { categories: categories.map((c) => ({ ...c, products: c.products.map((p) => ({ ...p, optionGroups: p.groups.map((uuid) => ({ uuid })) })) })) };
            const cut = state.cut?.at === changes++ ? state.cut : undefined;
            if (cut && !cut.made) throw new NetworkError("unknown", "cut");
            const made = change(def, params, body);
            if (cut) throw new NetworkError("unknown", "cut");
            return made;
        },
    } as unknown as ApiClient;
    return { client, categories, groups, products, state, optionGroups };
}
const run = (client: ApiClient, wanted: WantedMenu, added: string[] = []) =>
    addToMenu(client, "s1", wanted, { onAdded: (key) => added.push(key), signal: new AbortController().signal });

function expectWholeSample({ categories, groups, products }: ReturnType<typeof server>) {
    expect(categories.map(({ name }) => name)).toEqual(["Coffee", "Tea", "Food"]);
    expect(products().map(({ name }) => name)).toEqual(SAMPLE_MENU.flatMap(({ items }) => items.map(({ name }) => name)));
    expect(groups.map(({ name, options }) => [name, options.map((option) => option.name)])).toEqual([["Size", ["Small", "Medium", "Large"]]]);
    expect(products().filter((p) => p.groups.length > 0).map(({ name, groups }) => [name, groups.length])).toEqual([["Americano", 1], ["Latte", 1], ["Cappuccino", 1]]);
}

describe("the sample menu", () => {
    it("is 3 categories, 8 items and a size; adding it again changes nothing", async () => {
        const shop = server();
        const added: string[] = [];
        await run(shop.client, SAMPLE_MENU, added);
        expectWholeSample(shop);
        expect(added).toHaveLength(8);
        const changes = shop.state.changes();
        await run(shop.client, SAMPLE_MENU);
        expect(shop.state.changes()).toBe(changes);
        expect(sampleUnfinished(shop.categories, shop.optionGroups())).toBe(false);
    });

    it("is completed without duplicates wherever it was cut off", async () => {
        const whole = server();
        await run(whole.client, SAMPLE_MENU);
        for (let at = 0; at < whole.state.changes(); at++) {
            for (const made of [false, true]) {
                const shop = server();
                shop.state.cut = { at, made };
                await expect(run(shop.client, SAMPLE_MENU)).rejects.toBeInstanceOf(NetworkError);
                // Offered again once there is an item; until then the step isn't done anyway
                const last = made && at === whole.state.changes() - 1;
                if (shop.products().length > 0) expect(sampleUnfinished(shop.categories, shop.optionGroups())).toBe(!last);
                await run(shop.client, SAMPLE_MENU);
                expectWholeSample(shop);
            }
        }
    });

    it("leaves a renamed item alone", async () => {
        const shop = server();
        await run(shop.client, SAMPLE_MENU);
        shop.products()[0]!.name = "Short black";
        await run(shop.client, SAMPLE_MENU);
        expect(shop.products()).toHaveLength(8);
    });
});

it("someone's own items join a category that exists, each once", async () => {
    const shop = server();
    await run(shop.client, [{ name: "Coffee", items: [{ name: "Latte", basePrice: 400 }] }]);
    await run(shop.client, [{ name: "coffee", items: [{ name: "latte", basePrice: 400 }, { name: "Mocha", basePrice: 450 }] }]);
    expect(shop.categories.map(({ products }) => products.map(({ name }) => name))).toEqual([["Latte", "Mocha"]]);
    expect(shop.groups).toEqual([]);
    expect(sampleUnfinished(shop.categories, shop.optionGroups())).toBe(false);
});
