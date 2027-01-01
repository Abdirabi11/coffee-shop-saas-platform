import { z } from "zod";
import { inside, zMinor } from "./common.ts";

const named = { uuid: z.string(), name: z.string() };
const name = z.string().trim().min(1).max(100);

export const createCategoryBody = z.object({ storeUuid: z.uuid(), name, order: z.int().min(0).optional() });
export const createdCategory = inside("category", z.object(named));
// Inactive ones too, in menu order
export const categories = inside("categories", z.array(z.object({ ...named, isActive: z.boolean(), products: z.array(z.object(named)) })));
export type CategoryListItem = z.output<typeof categories>[number];

export const createProductBody = z.object({
    storeUuid: z.uuid(),
    categoryUuid: z.uuid(),
    name,
    basePrice: z.int().min(0), // minor units, before tax
    sku: z.string().min(1).max(50).optional(), // one per store
});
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
