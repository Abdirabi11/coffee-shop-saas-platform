import { z } from "zod";
import { inside, zMinor } from "./common.ts";

const named = { uuid: z.string(), name: z.string() };
const name = z.string().trim().min(1).max(100);

// Without a slug the server makes one from a-z and 0-9 in the name, which
// leaves nothing of a name in another script. One of each per store, too.
export const createCategoryBody = z.object({ storeUuid: z.uuid(), name, slug: z.string().min(1).max(120).optional(), order: z.int().min(0).optional() });
export const updateCategoryBody = z.object({ name, isActive: z.boolean(), isAvailable: z.boolean() }).partial();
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
    })),
})));
export type CategoryListItem = z.output<typeof categories>[number];
export type ProductListItem = CategoryListItem["products"][number];

// Null empties it
const details = {
    description: z.string().max(1000).nullable().optional(),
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
export const createdProduct = inside("product", z.object({ ...named, basePrice: zMinor }));

export const createOptionGroupBody = z.object({
    storeUuid: z.uuid(),
    name,
    selectionType: z.enum(["SINGLE", "MULTIPLE", "QUANTITY"]).optional(),
    minSelections: z.int().min(0).optional(),
    maxSelections: z.int().min(1).optional(),
    isRequired: z.boolean().optional(),
});
export const createdOptionGroup = inside("optionGroup", z.object(named));
export const optionGroups = inside("optionGroups", z.array(z.object({
    ...named,
    isActive: z.boolean(),
    options: z.array(z.object({ ...named, extraCost: zMinor })),
    _count: z.object({ productLinks: z.int() }),
}).transform(({ _count, ...group }) => ({ ...group, productCount: _count.productLinks }))));
export type OptionGroup = z.output<typeof optionGroups>[number];
export const createOptionBody = z.object({ name, extraCost: z.int().min(0).optional(), order: z.int().min(0).optional() });
export const createdOption = inside("option", z.object(named));

// The menu as customers get it, and what is switched off or out of hours too.
// Categories without products are left out.
export const menuPreview = inside("data", z.object({
    categories: z.array(z.object({
        ...named,
        products: z.array(z.object({ ...named, basePrice: zMinor, optionGroups: z.array(z.object(named)) })),
    })),
}));
