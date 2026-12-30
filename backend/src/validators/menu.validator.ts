import Joi from "joi";
import { z } from "zod";
import { IMAGE_FORMATS, MAX_IMAGE_BYTES, type ImageContentType } from "../services/media/ImageUpload.service.ts";

// ── Admin: categories and products (Zod) ────────────────────────────────────

const uuid = z.string().uuid();
const count = z.number().int().min(0);
// Where the image may live is checked by UploadController.requireOwnImage
const imageUrl = z.string().url().max(2000).nullish();

// These come from the path or the session. Refused rather than dropped, so a
// client that tries to move a record learns that it didn't.
const fixed = z.undefined({ error: "cannot be changed" }).optional();
const identity = { uuid: fixed, tenantUuid: fixed, storeUuid: fixed };

export const createCategorySchema = z.object({
    storeUuid: uuid,
    name: z.string().min(1).max(100),
    slug: z.string().min(1).max(120).optional(),
    description: z.string().max(500).nullish(),
    imageUrl,
    order: count.default(0),
    isActive: z.boolean().default(true),
    availableDays: z.array(z.enum(["MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY", "SUNDAY"])).optional(),
    timeSlots: z.array(z.object({
        start: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).optional(),
        end: z.string().regex(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).optional(),
    })).optional(),
});

export const updateCategorySchema = z.object({
    ...identity,
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(500).nullish(),
    imageUrl,
    order: count.optional(),
    isActive: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    availableDays: z.array(z.string().min(1)).optional(),
    timeSlots: z.array(z.record(z.string(), z.json())).optional(),
});

export const createProductSchema = z.object({
    storeUuid: uuid,
    categoryUuid: uuid,
    name: z.string().min(1).max(100),
    description: z.string().max(1000).nullish(),
    imageUrl,
    basePrice: count,
    sku: z.string().min(1).max(50).nullish(),
    trackInventory: z.boolean().default(false),
    currentStock: count.optional(),
    lowStockThreshold: count.optional(),
    isActive: z.boolean().default(true),
    isFeatured: z.boolean().default(false),
    tags: z.array(z.string().min(1)).optional(),
    calories: count.optional(),
    preparationTime: count.optional(),
});

export const updateProductSchema = z.object({
    ...identity,
    categoryUuid: uuid.optional(),
    name: z.string().min(1).max(100).optional(),
    description: z.string().max(1000).nullish(),
    imageUrl,
    basePrice: count.optional(),
    sku: z.string().min(1).max(50).nullish(),
    trackInventory: z.boolean().optional(),
    currentStock: count.optional(),
    lowStockThreshold: count.optional(),
    isActive: z.boolean().optional(),
    isAvailable: z.boolean().optional(),
    isFeatured: z.boolean().optional(),
    tags: z.array(z.string().min(1)).optional(),
    calories: count.optional(),
    preparationTime: count.optional(),
    order: count.optional(),
});

export const bulkUpdatePricesSchema = z.object({
    storeUuid: uuid,
    updates: z.array(z.object({ productUuid: uuid, newPrice: count })).min(1).max(100),
    reason: z.string().min(1).max(200).optional(),
});

export const bulkUpdateAvailabilitySchema = z.object({
    storeUuid: uuid,
    productUuids: z.array(uuid).min(1).max(100),
    isAvailable: z.boolean(),
    reason: z.string().min(1).max(200).optional(),
});

export const uploadSignatureSchema = z.object({
    storeUuid: uuid,
    kind: z.enum(["product", "category"]),
    contentType: z.enum(Object.keys(IMAGE_FORMATS) as ImageContentType[]),
    bytes: z.number().int().min(1).max(MAX_IMAGE_BYTES),
});

// ── Everything else (Joi, legacy) ───────────────────────────────────────────

export class MenuValidators {

    static trackAnalytics = Joi.object({
        storeUuid: Joi.string().uuid().required(),
        eventType: Joi.string().required(),
        eventCategory: Joi.string().required(),
        entityType: Joi.string().optional(),
        entityUuid: Joi.string().uuid().optional(),
        entityName: Joi.string().optional(),
        productPrice: Joi.number().optional(),
        quantity: Joi.number().integer().optional(),
        sessionId: Joi.string().optional(),
        deviceType: Joi.string().optional(),
        platform: Joi.string().optional(),
    });

    // MENU RETRIEVAL
    static getMenu = Joi.object({
        storeUuid: Joi.string().uuid().required(),
        includeUnavailable: Joi.boolean().optional(),
        categoryUuid: Joi.string().uuid().optional(),
    });

    static getProduct = Joi.object({
        productUuid: Joi.string().uuid().required(),
        storeUuid: Joi.string().uuid().required(),
    });

    // ORDER VALIDATION
    static validateOrder = Joi.object({
        productUuid: Joi.string().uuid().required(),
        quantity: Joi.number().integer().min(1).max(100).required(),
        selectedOptions: Joi.array().items(
        Joi.object({
            groupUuid: Joi.string().uuid().required(),
            optionUuids: Joi.array()
            .items(Joi.string().uuid())
            .min(0)
            .required(),
        })
        ).default([]),
    });
        
    // FAVORITES
    static toggleFavorite = Joi.object({
        productUuid: Joi.string().uuid().required(),
        storeUuid: Joi.string().uuid().required(),
    });

    // ANALYTICS
    static trackEvent = Joi.object({
        eventType: Joi.string()
        .valid(
            "MENU_VIEW",
            "CATEGORY_VIEW",
            "PRODUCT_VIEW",
            "PRODUCT_ADD_TO_CART",
            "FAVORITE_ADDED"
        )
        .required(),
        entityType: Joi.string()
        .valid("CATEGORY", "PRODUCT", "OPTION")
        .when("eventType", {
            is: Joi.string().regex(/VIEW|ADD/),
            then: Joi.required(),
            otherwise: Joi.optional(),
        }),
        entityUuid: Joi.string().uuid().optional(),
        productPrice: Joi.number().integer().min(0).optional(),
        quantity: Joi.number().integer().min(1).optional(),
        sessionId: Joi.string().optional(),
        deviceType: Joi.string()
        .valid("WEB", "IOS", "ANDROID", "TABLET", "DESKTOP")
        .optional(),
        platform: Joi.string()
        .valid("WEB", "IOS", "ANDROID")
        .optional(),
    });

    // SEARCH & FILTER
    static searchMenu = Joi.object({
        query: Joi.string().min(2).max(100).required(),
        storeUuid: Joi.string().uuid().required(),
        categoryUuid: Joi.string().uuid().optional(),
        maxResults: Joi.number().integer().min(1).max(50).default(20),
    });

    static filterMenu = Joi.object({
        minPrice: Joi.number().integer().min(0).optional(),
        maxPrice: Joi.number().integer().min(0).optional(),
        tags: Joi.array().items(Joi.string()).optional(),
        onlyFavorites: Joi.boolean().optional(),
        onlyAvailable: Joi.boolean().default(true),
        sortBy: Joi.string()
        .valid("price_asc", "price_desc", "name", "popularity")
        .optional(),
    }).custom((value, helpers) => {
        if (value.minPrice && value.maxPrice && value.minPrice > value.maxPrice) {
            return helpers.error("custom.invalidPriceRange");
        }
        return value;
    });

    // ADMIN - OPTION GROUP
    static createOptionGroup = Joi.object({
        storeUuid: Joi.string().uuid().required(),
        name: Joi.string().min(1).max(100).required(),
        description: Joi.string().max(500).optional().allow(null),
        selectionType: Joi.string()
            .valid("SINGLE", "MULTIPLE", "QUANTITY")
            .default("SINGLE"),
        minSelections: Joi.number().integer().min(0).default(0),
        maxSelections: Joi.number().integer().min(1).optional(),
        isRequired: Joi.boolean().default(false),
    }).custom((value, helpers) => {
        if (
            value.maxSelections &&
            value.minSelections > value.maxSelections
        ) {
            return helpers.error("custom.invalidSelectionRange");
        }
         return value;
    });

    // Option group updates and options: validators/menuAdmin.validator.ts (Zod)
}
