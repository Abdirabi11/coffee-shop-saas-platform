import { Prisma, type InventoryStatus, type StockUnit } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { eventBus } from "../../events/eventBus.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { AppError } from "../../utils/AppError.ts";
import { MenuCacheService } from "../menu/menuCache.service.ts";
import { InventoryOrderService } from "./InventoryOrder.service.ts";

type Tx = Prisma.TransactionClient;
type ProductScope = { tenantUuid: string; storeUuid: string; productUuid: string };

// What the inventory API shows of an item. No purchase prices: supervisors
// read these too.
const STOCK_FIELDS = {
    uuid: true,
    productUuid: true,
    currentStock: true,
    reservedStock: true,
    availableStock: true,
    reorderPoint: true,
    minStock: true,
    maxStock: true,
    unit: true,
    status: true,
    lastRestockedAt: true,
    updatedAt: true,
} as const satisfies Prisma.InventoryItemSelect;

export function stockView(item: Prisma.InventoryItemGetPayload<{ select: typeof STOCK_FIELDS }>) {
    const { uuid, productUuid, currentStock, reservedStock, availableStock, reorderPoint, minStock, maxStock, unit, status, lastRestockedAt, updatedAt } = item;
    return { uuid, productUuid, currentStock, reservedStock, availableStock, reorderPoint, minStock, maxStock, unit, status, lastRestockedAt, updatedAt };
}

export class InventoryService{

    static async adjustStock(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid: string;
        quantity: number; // Positive = increase, Negative = decrease
        type: "RESTOCK" | "ADJUSTMENT" | "WASTE" | "DAMAGE" | "TRANSFER" | "RETURN";
        reason: string;
        adjustedBy: string;
    }) {
        if (!Number.isInteger(input.quantity) || input.quantity === 0) {
            throw new Error("INVALID_QUANTITY");
        }

        const { updated, alertLowStock, availabilityChanged } = await prisma.$transaction(async (tx) => {
            const inventory = await tx.inventoryItem.findFirst({
                where: {
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    productUuid: input.productUuid,
                },
                select: { uuid: true },
            });

            if (!inventory) {
                throw new Error("INVENTORY_NOT_FOUND");
            };

            // One statement, relative to the row as it stands under its lock:
            // reservations and sales landing at the same time change the same
            // row and are never overwritten (the old read-then-write-absolute
            // values could erase them). A deduction may not take stock that
            // orders have reserved.
            const [row] = await tx.$queryRaw<Array<{
                currentStock: number;
                reservedStock: number;
                reorderPoint: number | null;
            }>>`
                UPDATE "InventoryItem"
                SET "currentStock"   = "currentStock" + ${input.quantity},
                    "quantity"       = "currentStock" + ${input.quantity},
                    "availableStock" = GREATEST(0, "currentStock" + ${input.quantity} - "reservedStock"),
                    "lastUpdated"    = NOW()
                WHERE "uuid" = ${inventory.uuid}
                ${input.quantity < 0
                    ? Prisma.sql`AND "currentStock" + ${input.quantity} >= "reservedStock"`
                    : Prisma.empty}
                RETURNING "currentStock", "reservedStock", "reorderPoint"
            `;

            if (!row) {
                throw new Error("INSUFFICIENT_STOCK");
            };

            const newCurrentStock = row.currentStock;
            const previousStock = newCurrentStock - input.quantity;

            if (input.type === "RESTOCK") {
                await tx.inventoryItem.update({
                    where: { uuid: inventory.uuid },
                    data: {
                        lastRestockedAt: new Date(),
                        lastRestockedBy: input.adjustedBy,
                        lastRestockQty: Math.abs(input.quantity),
                        lastRestocked: new Date(),
                    },
                });
            }

            await InventoryOrderService.refreshStatus(tx, inventory.uuid);

            // Movement log (all required fields included)
            await tx.inventoryMovement.create({
                data: {
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    inventoryItemUuid: inventory.uuid,
                    productUuid: input.productUuid,
                    type: input.type,
                    quantity: input.quantity,
                    previousStock,
                    newStock: newCurrentStock,
                    referenceType: "MANUAL",
                    reason: input.reason,
                    performedBy: input.adjustedBy,
                },
            });

            await tx.inventoryTransaction.create({
                data: {
                    tenantUuid: input.tenantUuid,
                    storeUuid: input.storeUuid,
                    inventoryItemUuid: inventory.uuid,
                    productUuid: input.productUuid,
                    quantity: input.quantity,
                    previousQuantity: previousStock,
                    newQuantity: newCurrentStock,
                    reason: input.type,
                    createdBy: input.adjustedBy,
                },
            });

            // Low stock alert (use InventoryItem.reorderPoint, not Product.lowStockThreshold).
            // The flag is claimed with a conditional update, so concurrent
            // adjustments raise one alert between them.
            let alertLowStock = false;
            if (row.reorderPoint !== null && newCurrentStock <= row.reorderPoint) {
                const claim = await tx.inventoryItem.updateMany({
                    where: { uuid: inventory.uuid, lowStockAlertSent: false },
                    data: { lowStockAlertSent: true },
                });
                alertLowStock = claim.count === 1;
            } else if (newCurrentStock > 0) {
                await tx.inventoryItem.updateMany({
                    where: {
                        uuid: inventory.uuid,
                        OR: [{ lowStockAlertSent: true }, { outOfStockAlertSent: true }],
                    },
                    data: { lowStockAlertSent: false, outOfStockAlertSent: false },
                });
            }

            const updated = await tx.inventoryItem.findUniqueOrThrow({
                where: { uuid: inventory.uuid },
            });

            const inStock = (stock: number) => stock > row.reservedStock;
            return { updated, alertLowStock, availabilityChanged: inStock(previousStock) !== inStock(newCurrentStock) };
        });

        // The menu says whether a product is in stock, not how it got there
        if (availabilityChanged) await this.refreshMenu(input, input.adjustedBy);

        // After the commit, so a rolled-back adjustment never raises an alert
        if (alertLowStock) {
            const product = await prisma.product.findUnique({
                where: { uuid: input.productUuid },
                select: { name: true },
            });

            eventBus.emit("INVENTORY_LOW_STOCK", {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                productUuid: input.productUuid,
                productName: product?.name,
                currentStock: updated.currentStock,
                threshold: updated.reorderPoint,
            });
        }

        logWithContext("info", "[Inventory] Stock adjusted", {
            productUuid: input.productUuid,
            type: input.type,
            adjustment: input.quantity,
            newStock: updated.currentStock,
        });

        MetricsService.increment("inventory.adjusted", 1, { type: input.type });
        return updated;
    }

    // Releases an order's ACTIVE reservations (ExpiredReservationCleanupJob).
    // InventoryOrderService.releaseForOrder claims each reservation
    // conditionally, so calling this once per reservation of the same order is
    // safe: the first call releases them all and the rest are no-ops.
    static async releaseStock(input: { orderUuid: string }) {
        return InventoryOrderService.releaseForOrder({ orderUuid: input.orderUuid });
    }

    static async checkStock(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid: string;
        requestedQuantity: number;
    }): Promise<{ available: boolean; currentStock: number; availableStock: number }> {
        const inventory = await prisma.inventoryItem.findFirst({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                productUuid: input.productUuid,
            },
        });
    
        if (!inventory) {
            return { available: false, currentStock: 0, availableStock: 0 };
        }
    
        // Use availableStock (currentStock - reservedStock) — NOT the old quantity - reservedQuantity
        return {
            available: inventory.availableStock >= input.requestedQuantity,
            currentStock: inventory.currentStock,
            availableStock: inventory.availableStock,
        };
    }
    
    static async checkBulkAvailability(input: {
        tenantUuid: string;
        storeUuid: string;
        items: Array<{ productUuid: string; quantity: number }>;
    }) {
        const unavailable: Array<{
            productUuid: string;
            requested: number;
            available: number;
        }> = [];
    
        for (const item of input.items) {
            const result = await this.checkStock({
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                productUuid: item.productUuid,
                requestedQuantity: item.quantity,
            });
        
            if (!result.available) {
                unavailable.push({
                    productUuid: item.productUuid,
                    requested: item.quantity,
                    available: result.availableStock,
                });
            }
        }
    
        return { allAvailable: unavailable.length === 0, unavailable };
    }

    static async getStatus(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid: string;
    }) {
        const inventory = await prisma.inventoryItem.findFirst({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                productUuid: input.productUuid,
            },
            include: { product: { select: { name: true } } },
        });
    
        if (!inventory) {
            return { exists: false, status: "NOT_TRACKED" as const };
        }
    
        return {
            exists: true,
            productName: inventory.product?.name,
            currentStock: inventory.currentStock,
            reservedStock: inventory.reservedStock,
            availableStock: inventory.availableStock,
            reorderPoint: inventory.reorderPoint,
            minStock: inventory.minStock,
            unit: inventory.unit,
            status: inventory.status,
            lastRestockedAt: inventory.lastRestockedAt,
            autoReorder: inventory.autoReorder,
            averageCost: inventory.averageCost,
        };
    }
 
    // Tracked products of a store, by name
    static async getStoreInventory(input: {
        tenantUuid: string;
        storeUuid: string;
        status?: InventoryStatus;
        search?: string;
        cursor?: string; // uuid of the last item of the previous page
        limit?: number;
    }) {
        const limit = input.limit ?? 50;
        const rows = await prisma.inventoryItem.findMany({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                status: input.status,
                product: {
                    trackInventory: true,
                    isDeleted: false,
                    ...(input.search && {
                        OR: [
                            { name: { contains: input.search, mode: "insensitive" } },
                            { sku: { contains: input.search, mode: "insensitive" } },
                        ],
                    }),
                },
            },
            select: { ...STOCK_FIELDS, product: { select: { name: true, sku: true, imageUrl: true, basePrice: true } } },
            orderBy: [{ product: { name: "asc" } }, { uuid: "asc" }],
            ...(input.cursor && { cursor: { uuid: input.cursor }, skip: 1 }),
            take: limit + 1,
        });
        return paged(rows, limit);
    }

    static async listMovements(input: {
        tenantUuid: string;
        storeUuid: string;
        productUuid?: string;
        from?: Date;
        to?: Date;
        cursor?: string;
        limit?: number;
    }) {
        const limit = input.limit ?? 50;
        const rows = await prisma.inventoryMovement.findMany({
            where: {
                tenantUuid: input.tenantUuid,
                storeUuid: input.storeUuid,
                productUuid: input.productUuid,
                createdAt: { gte: input.from, lt: input.to },
            },
            select: {
                uuid: true,
                productUuid: true,
                type: true,
                quantity: true,
                previousStock: true,
                newStock: true,
                reason: true,
                referenceType: true,
                referenceUuid: true,
                performedBy: true,
                createdAt: true,
                inventoryItem: { select: { product: { select: { name: true } } } },
            },
            orderBy: [{ createdAt: "desc" }, { uuid: "desc" }],
            ...(input.cursor && { cursor: { uuid: input.cursor }, skip: 1 }),
            take: limit + 1,
        });
        const { data, nextCursor } = paged(rows, limit);
        return {
            data: data.map(({ inventoryItem, ...movement }) => ({ ...movement, productName: inventoryItem.product.name })),
            nextCursor,
        };
    }

    static async assertProductInStore(scope: ProductScope, client: Tx = prisma) {
        const product = await client.product.findFirst({
            where: { uuid: scope.productUuid, tenantUuid: scope.tenantUuid, storeUuid: scope.storeUuid, isDeleted: false },
            select: { uuid: true },
        });
        if (!product) throw new AppError(404, "PRODUCT_NOT_FOUND", "Product not found in this store");
    }

    // Starts tracking a product with its opening stock, or changes the
    // thresholds of one that has an inventory record
    static async putItem(input: ProductScope & {
        openingStock?: number;
        reorderPoint?: number | null;
        minStock?: number;
        maxStock?: number | null;
        unit?: StockUnit;
        updatedBy: string;
    }) {
        const { tenantUuid, storeUuid, productUuid, openingStock, updatedBy } = input;
        const thresholds = { reorderPoint: input.reorderPoint, minStock: input.minStock, maxStock: input.maxStock, unit: input.unit };
        const exists = () => new AppError(409, "INVENTORY_ITEM_EXISTS", "This product already has an inventory record; change its stock with an adjustment");

        const result = await prisma.$transaction(async (tx) => {
            await this.assertProductInStore(input, tx);
            const existing = await tx.inventoryItem.findFirst({
                where: { tenantUuid, storeUuid, productUuid },
                select: { uuid: true },
            });
            if (existing && openingStock !== undefined) throw exists();
            if (!existing && openingStock === undefined) {
                throw new AppError(400, "OPENING_STOCK_REQUIRED", "openingStock is required to start tracking a product");
            }

            const item = existing
                ? await tx.inventoryItem.update({ where: { uuid: existing.uuid }, data: thresholds, select: { uuid: true } })
                : await this.createItem(tx, { tenantUuid, storeUuid, productUuid, openingStock: openingStock!, thresholds, createdBy: updatedBy });
            await InventoryOrderService.refreshStatus(tx, item.uuid);

            return {
                item: await tx.inventoryItem.findUniqueOrThrow({ where: { uuid: item.uuid }, select: STOCK_FIELDS }),
                created: !existing,
            };
        }).catch((error: unknown) => {
            // Of two first PUTs at once, the second hits the unique productUuid
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") throw exists();
            throw error;
        });

        if (result.created) await this.refreshMenu(input, updatedBy);
        return result;
    }

    private static async createItem(tx: Tx, input: ProductScope & {
        openingStock: number;
        thresholds: Pick<Prisma.InventoryItemUncheckedCreateInput, "reorderPoint" | "minStock" | "maxStock" | "unit">;
        createdBy: string;
    }) {
        const { tenantUuid, storeUuid, productUuid, openingStock } = input;
        const item = await tx.inventoryItem.create({
            data: {
                tenantUuid, storeUuid, productUuid, ...input.thresholds,
                currentStock: openingStock,
                availableStock: openingStock,
                quantity: openingStock,
            },
            select: { uuid: true },
        });
        await tx.product.update({ where: { uuid: productUuid, tenantUuid }, data: { trackInventory: true } });

        // So the movements add up to the stock from the first one on
        if (openingStock > 0) {
            await tx.inventoryMovement.create({
                data: {
                    tenantUuid, storeUuid, productUuid, inventoryItemUuid: item.uuid,
                    type: "ADJUSTMENT", quantity: openingStock, previousStock: 0, newStock: openingStock,
                    referenceType: "MANUAL", reason: "Opening stock", performedBy: input.createdBy,
                },
            });
            await tx.inventoryTransaction.create({
                data: {
                    tenantUuid, storeUuid, productUuid, inventoryItemUuid: item.uuid,
                    quantity: openingStock, previousQuantity: 0, newQuantity: openingStock,
                    reason: "ADJUSTMENT", createdBy: input.createdBy,
                },
            });
        }
        return item;
    }

    // Orders stop using the product's stock; the record and its movements stay
    static async stopTracking(input: ProductScope & { updatedBy: string }) {
        const item = await prisma.$transaction(async (tx) => {
            await this.assertProductInStore(input, tx);
            const item = await this.lockUnreserved(tx, input);
            if (!item) throw new AppError(404, "INVENTORY_NOT_FOUND", "This product has no inventory record");
            await tx.product.update({
                where: { uuid: input.productUuid, tenantUuid: input.tenantUuid },
                data: { trackInventory: false },
            });
            return tx.inventoryItem.findUniqueOrThrow({ where: { uuid: item.uuid }, select: STOCK_FIELDS });
        });
        await this.refreshMenu(input, input.updatedBy);
        return item;
    }

    // Locks the product's inventory row and refuses while orders hold some of
    // it. Tracking may only be switched off under this lock.
    static async lockUnreserved(tx: Tx, scope: { tenantUuid: string; productUuid: string }) {
        const [item] = await tx.$queryRaw<Array<{ uuid: string; reservedStock: number }>>`
            SELECT "uuid", "reservedStock" FROM "InventoryItem"
            WHERE "productUuid" = ${scope.productUuid} AND "tenantUuid" = ${scope.tenantUuid}
            FOR UPDATE
        `;
        if (item && item.reservedStock > 0) {
            throw new AppError(409, "INVENTORY_RESERVED", "Open orders have reserved this product; finish or cancel them first");
        }
        return item;
    }

    // The menu carries trackInventory and inStock. Its cache expires on its
    // own, so a failure here must not fail a change that is already saved.
    private static async refreshMenu(scope: { tenantUuid: string; storeUuid: string }, triggeredBy: string) {
        await MenuCacheService.invalidate({
            tenantUuid: scope.tenantUuid,
            storeUuid: scope.storeUuid,
            reason: "AVAILABILITY_CHANGE",
            triggeredBy,
        }).catch((error: Error) => {
            logWithContext("warn", "[Inventory] Menu cache invalidation failed", {
                storeUuid: scope.storeUuid,
                error: error.message,
            });
        });
    }
}

// Rows are fetched one past the limit to see whether there is a next page
function paged<T extends { uuid: string }>(rows: T[], limit: number) {
    const data = rows.slice(0, limit);
    return { data, nextCursor: rows.length > limit ? data[data.length - 1].uuid : null };
}
