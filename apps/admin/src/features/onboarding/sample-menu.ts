import { type ApiClient, ApiError, endpoints } from "@coffee-shop/api-client";

export type WantedItem = { name: string; basePrice: number; sku?: string; sizes?: boolean };
export type WantedMenu = ReadonlyArray<{ name: string; items: readonly WantedItem[] }>;

// Prices in cents, to be changed by the owner. A sku is unique in its store,
// so two tabs adding these at once can't make two of any.
export const SAMPLE_MENU: WantedMenu = [
    { name: "Coffee", items: [
        { name: "Espresso", basePrice: 250, sku: "SAMPLE-ESPRESSO" },
        { name: "Americano", basePrice: 300, sku: "SAMPLE-AMERICANO", sizes: true },
        { name: "Latte", basePrice: 400, sku: "SAMPLE-LATTE", sizes: true },
        { name: "Cappuccino", basePrice: 400, sku: "SAMPLE-CAPPUCCINO", sizes: true },
    ] },
    { name: "Tea", items: [
        { name: "Black tea", basePrice: 200, sku: "SAMPLE-BLACK-TEA" },
        { name: "Spiced tea", basePrice: 250, sku: "SAMPLE-SPICED-TEA" },
    ] },
    { name: "Food", items: [
        { name: "Croissant", basePrice: 300, sku: "SAMPLE-CROISSANT" },
        { name: "Banana bread", basePrice: 350, sku: "SAMPLE-BANANA-BREAD" },
    ] },
];
const SIZE = { name: "Size", options: [{ name: "Small", extraCost: 0 }, { name: "Medium", extraCost: 50 }, { name: "Large", extraCost: 100 }] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const find = <T extends { name: string }>(list: readonly T[], name: string) => list.find((entry) => same(entry.name, name));
type Listed = ReadonlyArray<{ name: string; products: ReadonlyArray<{ name: string }> }>;
const findItem = <T extends { name: string }>(categories: ReadonlyArray<{ name: string; products: readonly T[] }>, category: string, item: string) => find(find(categories, category)?.products ?? [], item);
export const itemKey = (category: string, item: string) => `${category}/${item}`;

// The Size group is the first thing the sample menu makes, so without it
// nobody has started; someone's own Latte doesn't count
export function sampleUnfinished(categories: Listed, groups: ReadonlyArray<{ name: string; productCount: number }>): boolean {
    const size = find(groups, SIZE.name);
    if (!size) return false;
    const items = SAMPLE_MENU.flatMap(({ name, items }) => items.map((item) => ({ ...item, category: name })));
    const present = items.filter((item) => findItem(categories, item.category, item.name));
    return present.length > 0 && (present.length < items.length || size.productCount < items.filter(({ sizes }) => sizes).length);
}

const hasCode = (error: unknown, code: string) => error instanceof ApiError && error.code === code;

// Adds what isn't there yet, one thing at a time, so it can be run again
// after any failure, one without an answer included. Names are compared,
// because the server lets two products have the same one.
export async function addToMenu(client: ApiClient, storeUuid: string, wanted: WantedMenu, { onAdded, signal }: { onAdded: (key: string) => void; signal: AbortSignal }) {
    const params = { storeUuid };
    const list = () => client.request(endpoints.menu.categories, { params, signal });
    let existing = await list();

    let size: { uuid: string } | undefined;
    const sized = new Set<string>(); // products that have it
    if (wanted.some(({ items }) => items.some(({ sizes }) => sizes))) {
        const found = find((await client.request(endpoints.menu.optionGroups, { params, signal })).filter(({ isActive }) => isActive), SIZE.name);
        size = found ?? await client.request(endpoints.menu.createOptionGroup, {
            body: { storeUuid, name: SIZE.name, selectionType: "SINGLE", isRequired: true, minSelections: 1, maxSelections: 1 }, signal,
        });
        for (const [order, option] of SIZE.options.entries()) {
            if (find(found?.options ?? [], option.name)) continue;
            await client.request(endpoints.menu.addOption, { params: { groupUuid: size.uuid }, body: { ...option, order }, signal });
        }
        // Linking twice would show the choice twice
        if (found && found.productCount > 0) {
            const { categories } = await client.request(endpoints.menu.preview, { params, signal });
            for (const product of categories.flatMap(({ products }) => products)) {
                if (product.optionGroups.some(({ uuid }) => uuid === found.uuid)) sized.add(product.uuid);
            }
        }
    }

    for (const [order, { name, items }] of wanted.entries()) {
        let category: { uuid: string } | undefined = find(existing, name);
        if (!category) {
            try {
                category = await client.request(endpoints.menu.createCategory, { body: { storeUuid, name, order }, signal });
            } catch (error) {
                // Made in another tab since
                if (!hasCode(error, "DUPLICATE_CATEGORY")) throw error;
                existing = await list();
                category = find(existing, name);
                if (!category) throw error;
            }
        }
        for (const { sizes, ...item } of items) {
            let product: { uuid: string } | undefined = findItem(existing, name, item.name);
            if (!product) {
                try {
                    product = await client.request(endpoints.menu.createProduct, { body: { storeUuid, categoryUuid: category.uuid, ...item }, signal });
                } catch (error) {
                    // The sku is taken: added in another tab, or renamed
                    if (!hasCode(error, "DUPLICATE_PRODUCT")) throw error;
                }
            }
            if (sizes && size && product && !sized.has(product.uuid)) {
                await client.request(endpoints.menu.linkOptionGroup, { params: { productUuid: product.uuid, groupUuid: size.uuid }, body: { displayOrder: 0 }, signal });
            }
            onAdded(itemKey(name, item.name));
        }
    }
}
