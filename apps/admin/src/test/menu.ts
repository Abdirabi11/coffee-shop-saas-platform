// Answers about the menu, in the server's own shape
const always = { isActive: true, isAvailable: true, availableDays: [], timeSlots: null, availableFrom: null, availableUntil: null, order: 0 };
export const product = (uuid: string, name: string, extra: object = {}) => ({
    ...always, uuid, name, description: null, imageUrl: null, sku: null, basePrice: 450, tags: [], calories: null, preparationTime: null, isFeatured: false, trackInventory: false, optionGroups: [],
    updatedAt: "2027-01-01T09:00:00.000Z", ...extra,
});
export const option = (uuid: string, name: string, extra: object = {}) => ({ uuid, name, extraCost: 0, order: 0, isActive: true, isAvailable: true, ...extra });
export const group = (uuid: string, name: string, options: object[] = [], extra: object = {}) =>
    ({ uuid, name, isActive: true, selectionType: "SINGLE", minSelections: 1, maxSelections: 1, options, _count: { productLinks: 0 }, ...extra });
export const category = (uuid: string, name: string, products: object[] = [], extra: object = {}) => ({ ...always, uuid, name, slug: name.toLowerCase(), imageUrl: null, products, ...extra });
