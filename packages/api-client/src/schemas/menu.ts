import { DayOfWeek } from "@coffee-shop/shared-types";
import { z } from "zod";
import { inside, zMinor, zTime } from "./common.ts";

const named = { uuid: z.string(), name: z.string() };
const name = z.string().trim().min(1).max(100);

// Without a slug the server makes one from a-z and 0-9 in the name, which
// leaves nothing of a name in another script. One of each per store, too.
export const createCategoryBody = z.object({ storeUuid: z.uuid(), name, slug: z.string().min(1).max(120).optional(), order: z.int().min(0).optional() });
const imageUrl = z.url().max(2000).nullable(); // one from uploadImage
export const updateCategoryBody = z.object({ name, imageUrl, isActive: z.boolean(), isAvailable: z.boolean() }).partial();
export const reorderCategoriesBody = z.object({ storeUuid: z.uuid(), categoryUuids: z.array(z.uuid()).min(1) }); // every one of the store's
export const createdCategory = inside("category", z.object(named));
// isActive: on the menu at all. isAvailable: the switch for sold out, whatever
// the schedule says.
const offered = {
    ...named,
    isActive: z.boolean(),
    isAvailable: z.boolean(),
    availableDays: z.array(z.string()),
    timeSlots: z.array(z.object({ start: z.string(), end: z.string() })).nullable(),
    availableFrom: z.string().nullable(),
    availableUntil: z.string().nullable(),
    order: z.int(),
};
// Inactive ones too, in menu order
export const categories = inside("categories", z.array(z.object({
    ...offered,
    slug: z.string(),
    imageUrl: z.string().nullable(),
    products: z.array(z.object({
        ...offered,
        description: z.string().nullable(),
        imageUrl: z.string().nullable(),
        sku: z.string().nullable(),
        basePrice: zMinor,
        tags: z.array(z.string()),
        calories: z.int().nullable(),
        preparationTime: z.int().nullable(), // minutes
        isFeatured: z.boolean(),
        trackInventory: z.boolean(),
        updatedAt: z.string(),
        optionGroups: z.array(z.object({ optionGroupUuid: z.string() }).transform((link) => link.optionGroupUuid)),
    })),
})));
export type CategoryListItem = z.output<typeof categories>[number];
export type ProductListItem = CategoryListItem["products"][number];

// Replaces all of it: what is left out is cleared. Days and times are the
// store's clock, both ends included; no days is every day, no slots all day.
export const scheduleBody = z.object({
    availableDays: z.array(z.enum(DayOfWeek)),
    timeSlots: z.array(z.object({ start: zTime, end: zTime }).refine(({ start, end }) => start < end, "Split a slot that goes past midnight")).max(10),
    availableFrom: z.iso.datetime().nullable(),
    availableUntil: z.iso.datetime().nullable(),
});

// Null empties it
const details = {
    description: z.string().max(1000).nullable().optional(),
    imageUrl: imageUrl.optional(),
    sku: z.string().min(1).max(50).nullable().optional(), // one per store
    tags: z.array(z.string().min(1)).optional(),
    calories: z.int().min(0).nullable().optional(),
    preparationTime: z.int().min(0).nullable().optional(),
    isActive: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
};
const price = z.int().min(0); // minor units, before tax
export const createProductBody = z.object({ storeUuid: z.uuid(), categoryUuid: z.uuid(), name, basePrice: price, ...details });
export const updateProductBody = z.object({ categoryUuid: z.uuid().optional(), name: name.optional(), basePrice: price.optional(), isAvailable: z.boolean().optional(), ...details });
export const BULK_LIMIT = 100;
export const bulkPricesBody = z.object({ storeUuid: z.uuid(), updates: z.array(z.object({ productUuid: z.uuid(), newPrice: price })).min(1).max(BULK_LIMIT) });
export const bulkPriceResults = inside("results", z.array(z.object({ productUuid: z.string(), success: z.boolean() })));
export const bulkAvailabilityBody = z.object({ storeUuid: z.uuid(), productUuids: z.array(z.uuid()).min(1).max(BULK_LIMIT), isAvailable: z.boolean() });
export const createdProduct = inside("product", z.object({ ...named, basePrice: zMinor }));

const selectionType = z.enum(["SINGLE", "MULTIPLE", "QUANTITY"]); // QUANTITY: the same one more than once
const rules = { selectionType: selectionType.optional(), minSelections: z.int().min(0).max(50).optional(), isRequired: z.boolean().optional() };
const max = z.int().min(1).max(50);
export const createOptionGroupBody = z.object({ storeUuid: z.uuid(), name, ...rules, maxSelections: max.optional() });
export const updateOptionGroupBody = z.object({ name: name.optional(), ...rules, maxSelections: max.nullable().optional(), isActive: z.boolean().optional() }); // null: no limit
export const createdOptionGroup = inside("optionGroup", z.object(named));
export const optionGroups = inside("optionGroups", z.array(z.object({
    ...named,
    isActive: z.boolean(),
    selectionType,
    minSelections: z.int(),
    maxSelections: z.int().nullable(),
    options: z.array(z.object({ ...named, extraCost: zMinor, order: z.int(), isActive: z.boolean(), isAvailable: z.boolean() })), // removed ones too: not isActive
    _count: z.object({ productLinks: z.int() }),
}).transform(({ _count, ...group }) => ({ ...group, productCount: _count.productLinks }))));
export type OptionGroup = z.output<typeof optionGroups>[number];
export const createOptionBody = z.object({ name, extraCost: z.int().min(0).optional(), order: z.int().min(0).optional() });
export const updateOptionBody = z.object({ name, extraCost: z.int().min(0), isActive: z.boolean(), isAvailable: z.boolean() }).partial();
export const linkOptionGroupBody = z.object({ displayOrder: z.int().min(0) });
export const createdOption = inside("option", z.object(named));

// The menu as customers get it, and what is switched off or out of hours too.
// Categories without products are left out.
export const menuPreview = inside("data", z.object({
    categories: z.array(z.object({
        ...named,
        products: z.array(z.object({ ...named, basePrice: zMinor, optionGroups: z.array(z.object(named)) })),
    })),
}));
