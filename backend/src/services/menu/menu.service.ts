import crypto from "node:crypto";
import { getCacheVersion } from "../../infrastructure/cache/cacheVersion.ts";
import type { Prisma } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { AppError } from "../../utils/AppError.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { withCache } from "../../infrastructure/cache/cache.ts";
import { storeLocalTime } from "../../utils/date.ts";

export class MenuService {
 
    // Get store menu with caching
    static async getStoreMenu(input: {
        tenantUuid: string;
        storeUuid: string;
        includeUnavailable?: boolean;
        userUuid?: string;
    }) {
        const startTime = Date.now();
 
        try {
            // Version stays store-level so one bump invalidates every variant;
            // the data key carries tenantUuid so entries are never shared
            // across tenants.
            const version = await getCacheVersion(`menu:${input.storeUuid}`);
            const cacheKey = `menu:${input.tenantUuid}:${input.storeUuid}:v${version}:${input.includeUnavailable ? "all" : "available"}`;
 
            const menu = await withCache(cacheKey, 300, async () => {
                MetricsService.increment("menu.cache.miss");

                const built = await this.buildMenu({
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    includeUnavailable: input.includeUnavailable,
                });

                const duration = Date.now() - startTime;
                MetricsService.timing("menu.load.duration", duration);

                return built;
            });

            return input.userUuid ? this.applyPersonalization(menu, input.userUuid) : menu;
        } catch (error: any) {
            if (error.message === "STORE_NOT_FOUND") throw error;

            logWithContext("error", "[Menu] Failed to get menu", {
                storeUuid: input.storeUuid,
                error: error.message,
            });
            MetricsService.increment("menu.error");
            throw new Error("MENU_FETCH_FAILED");
        }
    }
 
    // Everything a till needs to sell offline: the whole menu whatever the
    // time of day, with the schedules to apply locally (checkAvailability's
    // rules, in the store's timezone), and how the store charges and opens.
    // Here isAvailable is the manual switch alone, not the schedule.
    //
    // Returns the ETag first, so an unchanged catalog costs no menu build.
    static async getPosCatalog(input: { tenantUuid: string; storeUuid: string }) {
        const { tenantUuid, storeUuid } = input;
        const store = await prisma.store.findFirst({
            where: { uuid: storeUuid, tenantUuid },
            select: { taxRate: true, serviceChargeRate: true, currency: true, timezone: true, updatedAt: true },
        });
        if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");

        // Exception dates are the store's calendar dates, kept as UTC midnight
        const today = new Date(`${storeLocalTime(new Date(), store.timezone).date}T00:00:00.000Z`);
        const [version, hours, hourExceptions, stock] = await Promise.all([
            getCacheVersion(`menu:${storeUuid}`),
            prisma.storeOpeningHour.findMany({
                where: { storeUuid, isActive: true },
                select: { dayOfWeek: true, openTime: true, closeTime: true, isClosed: true, is24Hours: true },
                orderBy: { dayOfWeek: "asc" },
            }),
            prisma.storeHourException.findMany({
                where: {
                    storeUuid,
                    isActive: true,
                    exceptionDate: { gte: today, lt: new Date(today.getTime() + 14 * 24 * 60 * 60 * 1000) },
                },
                select: { exceptionDate: true, name: true, isClosed: true, is24Hours: true, customHours: true },
                orderBy: { exceptionDate: "asc" },
            }),
            prisma.inventoryItem.findMany({
                where: { tenantUuid, storeUuid, product: { trackInventory: true } },
                select: { productUuid: true, availableStock: true },
                orderBy: { productUuid: "asc" },
            }),
        ]);

        const storeInfo = {
            taxRate: store.taxRate.toNumber(),
            serviceChargeRate: store.serviceChargeRate.toNumber(),
            currency: store.currency,
            timezone: store.timezone,
            hours,
            hourExceptions: hourExceptions.map(({ exceptionDate, ...e }) => ({
                ...e, date: exceptionDate.toISOString().slice(0, 10),
            })),
        };
        // Neither a change of hours nor a sale touches the menu version or the
        // store row, so the store block and the stock are hashed as well
        const hash = crypto.createHash("sha256")
            .update(JSON.stringify([tenantUuid, storeUuid, version, store.updatedAt, storeInfo, stock]))
            .digest("hex").slice(0, 32);

        return {
            etag: `"${hash}"`,
            build: async () => {
                const menu = await withCache(
                    `pos-catalog:${tenantUuid}:${storeUuid}:v${version}:${store.updatedAt.getTime()}`,
                    300,
                    () => this.buildMenu({ tenantUuid, storeUuid, includeUnavailable: true, withSchedules: true })
                );
                // The cached menu's stock may be minutes old; this is what the
                // ETag stands for
                const available = new Map(stock.map((item) => [item.productUuid, item.availableStock]));
                const categories = menu.categories.map((category) => ({
                    ...category,
                    products: category.products.map((product) => {
                        if (!product.trackInventory) return product;
                        const currentStock = available.get(product.uuid) ?? 0;
                        return { ...product, currentStock, inStock: currentStock > 0 };
                    }),
                }));
                return { ...menu, categories, store: storeInfo };
            },
        };
    }

    // The raw schedule, for the till to evaluate; the public menu has only the outcome
    private static schedule(entity: {
        isAvailable: boolean;
        availableFrom: Date | null;
        availableUntil: Date | null;
        availableDays: string[];
        timeSlots: Prisma.JsonValue;
    }) {
        return {
            isAvailable: entity.isAvailable,
            availableDays: entity.availableDays,
            timeSlots: entity.timeSlots,
            availableFrom: entity.availableFrom,
            availableUntil: entity.availableUntil,
        };
    }

    // Build menu from database
    private static async buildMenu(input: {
        tenantUuid: string;
        storeUuid: string;
        includeUnavailable?: boolean;
        withSchedules?: boolean; // POS catalog only
    }) {
        const now = new Date();
 
        // Store must belong to the requesting tenant
        // NOTE: Store model uses `active` not `isActive`
        const store = await prisma.store.findFirst({
            where: { uuid: input.storeUuid, tenantUuid: input.tenantUuid },
            select: { uuid: true, name: true, active: true, timezone: true },
        });
 
        if (!store) {
            throw new Error("STORE_NOT_FOUND");
        }

        // Day and time-slot windows are store wall-clock times
        const local = storeLocalTime(now, store.timezone);
 
        if (!store.active) {
            return {
                storeUuid: input.storeUuid,
                storeName: store.name,
                isOpen: false,
                categories: [],
                generatedAt: now.toISOString(),
            };
        }
 
        const categories = await prisma.category.findMany({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                isActive: true,
                ...(input.includeUnavailable ? {} : { isAvailable: true }),
            },
            orderBy: { order: "asc" },
            include: {
                products: {
                    where: {
                        isActive: true,
                        isDeleted: false,
                        ...(input.includeUnavailable ? {} : { isAvailable: true }),
                    },
                    orderBy: { order: "asc" },
                    include: {
                        // InventoryItem is the stock orders draw on;
                        // Product.currentStock is never updated by a sale
                        inventory: { select: { availableStock: true } },
                        optionGroups: {
                            where: { optionGroup: { isActive: true } },
                            orderBy: { displayOrder: "asc" },
                            include: {
                                optionGroup: {
                                    include: {
                                        options: {
                                            // NOTE: Option model uses `isActive` not `active`
                                            where: {
                                                isActive: true,
                                                ...(input.includeUnavailable ? {} : { isAvailable: true }),
                                            },
                                            orderBy: { order: "asc" },
                                        },
                                    },
                                },
                            },
                        },
                    },
                },
            },
        });
 
        const menuCategories = categories
            .filter((category) => {
                if (!input.includeUnavailable) {
                    return this.checkAvailability(category, now, local) && category.products.length > 0;
                }
                return category.products.length > 0;
            })
            .map((category) => ({
                uuid: category.uuid,
                name: category.name,
                description: category.description,
                imageUrl: category.imageUrl,
                order: category.order,
                isAvailable: this.checkAvailability(category, now, local),
                ...(input.withSchedules && this.schedule(category)),
                products: category.products
                    .filter((product) => input.includeUnavailable || this.checkAvailability(product, now, local))
                    .map((product) => ({
                        uuid: product.uuid,
                        name: product.name,
                        description: product.description,
                        imageUrl: product.imageUrl,
                        basePrice: product.basePrice,
                        isAvailable: this.checkAvailability(product, now, local),
                        ...(input.withSchedules && this.schedule(product)),
                        isFeatured: product.isFeatured,
                        tags: product.tags,
                        calories: product.calories,
                        preparationTime: product.preparationTime,
                        trackInventory: product.trackInventory,
                        inStock: product.trackInventory ? (product.inventory?.availableStock ?? 0) > 0 : true,
                        currentStock: product.trackInventory ? product.inventory?.availableStock ?? 0 : null,
                        optionGroups: product.optionGroups.map((pog) => ({
                            uuid: pog.optionGroup.uuid,
                            name: pog.optionGroup.name,
                            description: pog.optionGroup.description,
                            selectionType: pog.optionGroup.selectionType,
                            minSelections: pog.minSelections ?? pog.optionGroup.minSelections,
                            maxSelections: pog.maxSelections ?? pog.optionGroup.maxSelections,
                            isRequired: pog.isRequired ?? pog.optionGroup.isRequired,
                            options: pog.optionGroup.options.map((option) => ({
                                uuid: option.uuid,
                                name: option.name,
                                description: option.description,
                                extraCost: option.extraCost,
                                isAvailable: option.isAvailable,
                                inStock: option.trackInventory ? (option.currentStock ?? 0) > 0 : true,
                            })),
                        })),
                    })),
            }));
 
        return {
            storeUuid: input.storeUuid,
            storeName: store.name,
            isOpen: true,
            categories: menuCategories,
            generatedAt: now.toISOString(),
            totalCategories: menuCategories.length,
            totalProducts: menuCategories.reduce((sum, c) => sum + c.products.length, 0),
        };
    }
 
    // Check time-based availability. availableFrom/Until are absolute instants;
    // availableDays and timeSlots are store-local wall-clock rules, checked
    // against `local` (the store's timezone), not the server's clock.
    private static checkAvailability(
        entity: {
            availableFrom?: Date | null;
            availableUntil?: Date | null;
            availableDays?: string[];
            timeSlots?: any;
        },
        now: Date,
        local: { dayName: string; time: string }
    ): boolean {
        if (entity.availableFrom && now < entity.availableFrom) return false;
        if (entity.availableUntil && now > entity.availableUntil) return false;
 
        if (entity.availableDays && entity.availableDays.length > 0) {
            if (!entity.availableDays.includes(local.dayName)) return false;
        }
 
        // An empty list means no time restriction (as for availableDays), not
        // "never available"
        if (Array.isArray(entity.timeSlots) && entity.timeSlots.length > 0) {
            const currentTime = local.time;
            const isInSlot = entity.timeSlots.some((slot: any) =>
                currentTime >= slot.start && currentTime <= slot.end
            );
            if (!isInSlot) return false;
        }
 
        return true;
    }
 
    // Apply user favorites
    private static async applyPersonalization(menu: any, userUuid: string) {
        try {
            const favorites = await prisma.userFavorite.findMany({
                where: { userUuid },
                select: { productUuid: true },
            });
            const favoriteUuids = new Set(favorites.map((f) => f.productUuid));
 
            return {
                ...menu,
                categories: menu.categories.map((category: any) => ({
                    ...category,
                    products: category.products.map((product: any) => ({
                        ...product,
                        isFavorite: favoriteUuids.has(product.uuid),
                    })),
                })),
            };
        } catch {
            return menu;
        }
    }
 
    // Get single product, by the public route: only what the menu itself shows,
    // so a product that is hidden, or in a hidden category, isn't found
    static async getProduct(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid: string;
        userUuid?: string;
    }) {
        try {
            const product = await prisma.product.findUnique({
                where: { uuid: input.productUuid },
                include: {
                    category: { select: { uuid: true, name: true, isActive: true } },
                    store: { select: { timezone: true } },
                    inventory: { select: { availableStock: true } },
                    optionGroups: {
                        orderBy: { displayOrder: "asc" },
                        include: {
                            optionGroup: {
                                include: {
                                    options: {
                                        where: { isActive: true },
                                        orderBy: { order: "asc" },
                                    },
                                },
                            },
                        },
                    },
                },
            });
 
            if (!product || product.storeUuid !== input.storeUuid || product.tenantUuid !== input.tenantUuid) {
                throw new Error("PRODUCT_NOT_FOUND");
            }
            if (!product.isActive || product.isDeleted || !product.category?.isActive) {
                throw new Error("PRODUCT_NOT_FOUND");
            }
 
            const now = new Date();
            const isAvailable = this.checkAvailability(product, now, storeLocalTime(now, product.store.timezone));
 
            let isFavorite = false;
            if (input.userUuid) {
                const fav = await prisma.userFavorite.findFirst({
                    where: { userUuid: input.userUuid, productUuid: input.productUuid },
                });
                isFavorite = !!fav;
            }
 
            return {
                uuid: product.uuid,
                name: product.name,
                description: product.description,
                imageUrl: product.imageUrl,
                basePrice: product.basePrice,
                category: { uuid: product.category.uuid, name: product.category.name },
                isActive: product.isActive,
                isAvailable,
                isFeatured: product.isFeatured,
                isFavorite,
                tags: product.tags,
                calories: product.calories,
                preparationTime: product.preparationTime,
                trackInventory: product.trackInventory,
                inStock: product.trackInventory ? (product.inventory?.availableStock ?? 0) > 0 : true,
                currentStock: product.trackInventory ? product.inventory?.availableStock ?? 0 : null,
                optionGroups: product.optionGroups.map((pog) => ({
                    uuid: pog.optionGroup.uuid,
                    name: pog.optionGroup.name,
                    description: pog.optionGroup.description,
                    selectionType: pog.optionGroup.selectionType,
                    minSelections: pog.minSelections ?? pog.optionGroup.minSelections,
                    maxSelections: pog.maxSelections ?? pog.optionGroup.maxSelections,
                    isRequired: pog.isRequired ?? pog.optionGroup.isRequired,
                    options: pog.optionGroup.options.map((option) => ({
                        uuid: option.uuid,
                        name: option.name,
                        description: option.description,
                        extraCost: option.extraCost,
                        isAvailable: option.isAvailable,
                        inStock: option.trackInventory ? (option.currentStock ?? 0) > 0 : true,
                    })),
                })),
                viewCount: product.viewCount,
                orderCount: product.orderCount,
            };
        } catch (error: any) {
            if (error.message === "PRODUCT_NOT_FOUND") throw error;
            logWithContext("error", "[Menu] Get product failed", { error: error.message });
            throw new Error("PRODUCT_FETCH_FAILED");
        }
    }
 
    // Validate product + options before cart
    static async validateOrder(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid: string;
        quantity: number;
        selectedOptions: Array<{ groupUuid: string; optionUuids: string[] }>;
    }) {
        try {
            const product = await prisma.product.findUnique({
                where: { uuid: input.productUuid },
                include: {
                    inventory: { select: { availableStock: true } },
                    optionGroups: {
                        include: {
                            optionGroup: {
                                include: {
                                    options: { where: { isActive: true, isAvailable: true } },
                                },
                            },
                        },
                    },
                },
            });
 
            if (!product || product.storeUuid !== input.storeUuid) {
                return { valid: false, error: "PRODUCT_NOT_FOUND", message: "Product not found" };
            }
            if (!product.isActive || !product.isAvailable) {
                return { valid: false, error: "PRODUCT_NOT_AVAILABLE", message: "Product is not available" };
            }
            const availableStock = product.inventory?.availableStock ?? 0;
            if (product.trackInventory && availableStock < input.quantity) {
                return { valid: false, error: "INSUFFICIENT_STOCK", message: "Insufficient stock", availableStock };
            }
 
            const errors: string[] = [];
            let optionsCost = 0;
 
            for (const pog of product.optionGroups) {
                const selection = input.selectedOptions.find((s) => s.groupUuid === pog.optionGroup.uuid);
                const minSel = pog.minSelections ?? pog.optionGroup.minSelections;
                const maxSel = pog.maxSelections ?? pog.optionGroup.maxSelections;
                const isRequired = pog.isRequired ?? pog.optionGroup.isRequired;
                const selectedCount = selection?.optionUuids.length ?? 0;
 
                if (isRequired && selectedCount === 0) {
                    errors.push(`${pog.optionGroup.name} is required`);
                    continue;
                }
                if (selectedCount > 0 && selectedCount < minSel) {
                    errors.push(`${pog.optionGroup.name} requires at least ${minSel} selection(s)`);
                }
                if (maxSel && selectedCount > maxSel) {
                    errors.push(`${pog.optionGroup.name} allows maximum ${maxSel} selection(s)`);
                }
 
                if (selection) {
                    const validUuids = pog.optionGroup.options.map((o) => o.uuid);
                    const invalid = selection.optionUuids.filter((uuid) => !validUuids.includes(uuid));
 
                    if (invalid.length > 0) {
                        errors.push(`Invalid options selected for ${pog.optionGroup.name}`);
                    } else {
                        const selected = pog.optionGroup.options.filter((o) => selection.optionUuids.includes(o.uuid));
                        optionsCost += selected.reduce((sum, o) => sum + o.extraCost, 0);
                    }
                }
            }
 
            if (errors.length > 0) {
                return { valid: false, error: "INVALID_OPTIONS", message: "Invalid option selections", errors };
            }
 
            const itemPrice = product.basePrice + optionsCost;
            return {
                valid: true,
                pricing: {
                    basePrice: product.basePrice,
                    optionsCost,
                    itemPrice,
                    quantity: input.quantity,
                    totalPrice: itemPrice * input.quantity,
                },
                product: { uuid: product.uuid, name: product.name, imageUrl: product.imageUrl },
            };
        } catch (error: any) {
            logWithContext("error", "[Menu] Validation failed", { error: error.message });
            return { valid: false, error: "VALIDATION_FAILED", message: "Failed to validate order" };
        }
    }
 
    // Search menu
    static async searchMenu(input: {
        tenantUuid: string;
        storeUuid: string;
        query: string;
        categoryUuid?: string;
        maxResults?: number;
    }) {
        try {
            const searchTerm = input.query.toLowerCase();
 
            const products = await prisma.product.findMany({
                where: {
                    storeUuid: input.storeUuid,
                    isActive: true,
                    isAvailable: true,
                    isDeleted: false,
                    ...(input.categoryUuid ? { categoryUuid: input.categoryUuid } : {}),
                    OR: [
                        { name: { contains: searchTerm, mode: "insensitive" } },
                        { description: { contains: searchTerm, mode: "insensitive" } },
                        { tags: { has: searchTerm } },
                    ],
                },
                take: input.maxResults || 20,
                include: { category: { select: { uuid: true, name: true } } },
                orderBy: [{ orderCount: "desc" }, { name: "asc" }],
            });
 
            return {
                query: input.query,
                results: products.map((p) => ({
                    uuid: p.uuid,
                    name: p.name,
                    description: p.description,
                    imageUrl: p.imageUrl,
                    basePrice: p.basePrice,
                    category: p.category,
                    tags: p.tags,
                    isFeatured: p.isFeatured,
                })),
                count: products.length,
            };
        } catch (error: any) {
            logWithContext("error", "[Menu] Search failed", { error: error.message });
            throw new Error("SEARCH_FAILED");
        }
    }
}
