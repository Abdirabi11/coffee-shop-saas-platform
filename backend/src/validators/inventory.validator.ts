import { InventoryStatus, StockUnit } from "@prisma/client";
import { z } from "zod";

// Keeps a few adjustments well inside the column's 32-bit range
const MAX_UNITS = 1_000_000;
const units = z.number().int().min(0).max(MAX_UNITS);

const page = {
    cursor: z.string().uuid().optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
};

export const listItemsSchema = z.object({
    status: z.nativeEnum(InventoryStatus).optional(),
    search: z.string().trim().min(1).max(100).optional(),
    ...page,
});

// PUT .../items/:productUuid. openingStock starts the tracking; after that
// stock only moves through /adjust, so it is refused for an existing item.
export const putItemSchema = z
    .object({
        openingStock: units.optional(),
        reorderPoint: units.nullable().optional(),
        minStock: units.optional(),
        maxStock: units.nullable().optional(),
        unit: z.nativeEnum(StockUnit).optional(),
    })
    .refine((v) => v.maxStock == null || v.minStock === undefined || v.minStock <= v.maxStock, {
        message: "minStock must not be above maxStock",
        path: ["minStock"],
    });

// Losses are taken out, deliveries and returns put in. ADJUSTMENT (a count
// correction) and TRANSFER go either way.
const DIRECTION = { WASTE: -1, DAMAGE: -1, RESTOCK: 1, RETURN: 1, ADJUSTMENT: 0, TRANSFER: 0 } as const;

export const adjustStockSchema = z
    .object({
        quantity: z.number().int().min(-MAX_UNITS).max(MAX_UNITS).refine((q) => q !== 0, "must not be 0"),
        type: z.enum(Object.keys(DIRECTION) as Array<keyof typeof DIRECTION>),
        reason: z.string().trim().min(3).max(500),
    })
    // Without this a supervisor, who may only record losses, could add stock
    // as "WASTE"
    .refine((v) => DIRECTION[v.type] === 0 || Math.sign(v.quantity) === DIRECTION[v.type], {
        message: "must be negative for WASTE and DAMAGE, positive for RESTOCK and RETURN",
        path: ["quantity"],
    });

const instant = z.iso.datetime({ offset: true }).transform((value) => new Date(value));

export const listMovementsSchema = z
    .object({
        productUuid: z.string().uuid().optional(),
        from: instant.optional(), // inclusive
        to: instant.optional(), // exclusive
        ...page,
    })
    .refine((v) => !v.from || !v.to || v.from < v.to, { message: "from must be before to", path: ["from"] });
