// Answers about the menu, in the server's own shape
const always = { isActive: true, isAvailable: true, availableDays: [], timeSlots: null, availableFrom: null, availableUntil: null, order: 0 };
export const product = (uuid: string, name: string, extra: object = {}) => ({
    ...always, uuid, name, description: null, imageUrl: null, sku: null, basePrice: 450, tags: [], calories: null, preparationTime: null, isFeatured: false, trackInventory: false,
    updatedAt: "2027-01-01T09:00:00.000Z", ...extra,
});
export const category = (uuid: string, name: string, products: object[] = [], extra: object = {}) => ({ ...always, uuid, name, slug: name.toLowerCase(), products, ...extra });
