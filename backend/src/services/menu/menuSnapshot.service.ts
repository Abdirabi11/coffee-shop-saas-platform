import crypto from "crypto";
import { Prisma, SnapshotReason, type SnapshotType } from "@prisma/client";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MenuEventService } from "../../events/menu.events.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";
import { MenuDiffService } from "./MenuDiff.service.ts";

export class MenuSnapshotService{
  // The store's active snapshot if the menu still matches it, otherwise a new
  // version. A menu changed back to an earlier state is a new version too:
  // versions follow time, so an inactive row is never revived.
  static async createSnapshot(input: {
    tenantUuid: string;
    storeUuid: string;
    reason: string;
    triggeredBy?: string;
  }) {
    const { tenantUuid, storeUuid } = input;
    try {
      const { snapshot, previousUuid, created } = await prisma.$transaction(async (tx) => {
        // One at a time per store. The menu is read after the lock, so the
        // last of several changes is always in the last version.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('menu-snapshot:' || ${storeUuid}::text))`;

        const store = await tx.store.findFirst({ where: { uuid: storeUuid, tenantUuid }, select: { uuid: true } });
        if (!store) throw new Error("STORE_NOT_FOUND");

        const menu = await this.fetchCurrentMenu(tx, tenantUuid, storeUuid);
        const contentHash = this.hashContent(menu);

        const latest = { where: { tenantUuid, storeUuid }, orderBy: { version: "desc" } } as const;
        const active = await tx.menuSnapshot.findFirst({ ...latest, where: { ...latest.where, isActive: true } });
        if (active?.contentHash === contentHash) return { snapshot: active, previousUuid: undefined, created: false };

        // Past the highest version ever used, active or not: it is unique
        const last = await tx.menuSnapshot.findFirst({ ...latest, select: { version: true } });

        await tx.menuSnapshot.updateMany({
          where: { tenantUuid, storeUuid, isActive: true },
          data: { isActive: false, validUntil: new Date() },
        });

        const snapshot = await tx.menuSnapshot.create({
          data: {
            tenantUuid,
            storeUuid,
            version: (last?.version ?? 0) + 1,
            snapshotType: this.determineSnapshotType(input.reason),
            contentHash,
            categoriesHash: this.hashContent(menu.categories),
            productsHash: this.hashContent(menu.products),
            pricesHash: this.hashContent(menu.products.map((p) => ({ productUuid: p.uuid, basePrice: p.basePrice }))),
            categories: menu.categories,
            products: menu.products,
            optionGroups: menu.optionGroups,
            totalCategories: menu.categories.length,
            totalProducts: menu.products.length,
            totalActiveProducts: menu.products.filter((p) => p.isActive && p.isAvailable).length,
            totalOptionGroups: menu.optionGroups.length,
            totalOptions: menu.optionGroups.reduce((sum, g) => sum + g.options.length, 0),
            reason: this.toSnapshotReason(input.reason),
            triggerEvent: input.reason,
            triggeredBy: input.triggeredBy,
            previousVersionUuid: active?.uuid,
            isActive: true,
          },
        });
        return { snapshot, previousUuid: active?.uuid, created: true };
      }, { maxWait: 10_000, timeout: 20_000 }); // a burst of menu edits queues on the lock

      if (!created) {
        logWithContext("debug", "[MenuSnapshot] Menu unchanged", { snapshotUuid: snapshot.uuid });
        return snapshot;
      }

      if (previousUuid) {
        // The version stands without its diff
        await MenuDiffService.createDiff({
          tenantUuid,
          storeUuid,
          fromSnapshotUuid: previousUuid,
          toSnapshotUuid: snapshot.uuid,
        }).catch((error) => {
          logWithContext("error", "[MenuSnapshot] Diff creation failed", { error: error.message });
        });
      }

      await MenuEventService.emit("MENU_SNAPSHOT_CREATED", {
        tenantUuid,
        storeUuid,
        reason: input.reason,
        triggeredBy: input.triggeredBy,
        metadata: { version: snapshot.version, snapshotUuid: snapshot.uuid },
      });

      logWithContext("info", "[MenuSnapshot] Snapshot created", {
        snapshotUuid: snapshot.uuid,
        version: snapshot.version,
        reason: input.reason,
      });

      MetricsService.increment("menu.snapshot.created");

      return snapshot;

    } catch (error: any) {
      logWithContext("error", "[MenuSnapshot] Create failed", {
        storeUuid,
        error: error.message,
      });

      throw error;
    }
  }

  // The Order columns recording which menu it was sold from. A store has no
  // snapshot until its first menu change or nightly MenuSnapshotJob.
  static async versionForOrder(input: { tenantUuid: string; storeUuid: string }) {
    const { tenantUuid, storeUuid } = input;
    const active = await prisma.menuSnapshot.findFirst({
      where: { tenantUuid, storeUuid, isActive: true },
      orderBy: { version: "desc" },
      select: { uuid: true, version: true },
    });
    if (!active) {
      logWithContext("warn", "[MenuSnapshot] Store has no active snapshot; order gets menuVersion 1", { tenantUuid, storeUuid });
      return { menuSnapshotUuid: null, menuVersion: 1 };
    }
    return { menuSnapshotUuid: active.uuid, menuVersion: active.version };
  }

  static async getSnapshotHistory(input: {
    tenantUuid: string;
    storeUuid: string;
    limit?: number;
  }) {
    return prisma.menuSnapshot.findMany({
      where: { tenantUuid: input.tenantUuid, storeUuid: input.storeUuid },
      orderBy: { version: "desc" },
      take: input.limit || 10,
      select: {
        uuid: true,
        version: true,
        reason: true,
        triggeredBy: true,
        totalCategories: true,
        totalProducts: true,
        totalActiveProducts: true,
        hasChanges: true,
        generatedAt: true,
        createdAt: true,
      },
    });
  }

  // Everything returned is hashed, so only what the menu shows: a timestamp or
  // a stock count here would make a new version on every sale. uuid settles
  // ties in `order`, which defaults to 0 for every row.
  private static async fetchCurrentMenu(tx: Prisma.TransactionClient, tenantUuid: string, storeUuid: string) {
    const orderBy = [{ order: "asc" as const }, { uuid: "asc" as const }];

    const categories = await tx.category.findMany({
      where: { tenantUuid, storeUuid },
      orderBy,
      select: {
        uuid: true,
        name: true,
        description: true,
        order: true,
        isActive: true,
        isAvailable: true,
      },
    });

    const products = await tx.product.findMany({
      where: { tenantUuid, storeUuid, isDeleted: false },
      orderBy,
      select: {
        uuid: true,
        categoryUuid: true,
        name: true,
        description: true,
        basePrice: true,
        isActive: true,
        isAvailable: true,
        isFeatured: true,
        tags: true,
      },
    });

    const optionGroups = await tx.optionGroup.findMany({
      where: { tenantUuid, storeUuid },
      orderBy,
      select: {
        uuid: true,
        name: true,
        description: true,
        selectionType: true,
        minSelections: true,
        maxSelections: true,
        isRequired: true,
        order: true,
        isActive: true,
        options: {
          where: { isActive: true },
          orderBy,
          select: { uuid: true, name: true, description: true, extraCost: true, order: true, isAvailable: true },
        },
      },
    });

    return { categories, products, optionGroups };
  }

  // Keys sorted, so the same content always hashes the same
  private static hashContent(content: unknown): string {
    const stable = JSON.stringify(content, (_key, value) =>
      value && typeof value === "object" && !Array.isArray(value)
        ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)))
        : value
    );
    return crypto.createHash("sha256").update(stable).digest("hex");
  }

  // Callers pass their own event names (CATEGORY_CREATED, PRODUCT_UPDATED, ...).
  // Those the enum lacks are menu updates; triggerEvent keeps the original.
  private static toSnapshotReason(reason: string): SnapshotReason {
    return Object.values(SnapshotReason).find((known) => known === reason) ?? SnapshotReason.MENU_UPDATE;
  }

  private static determineSnapshotType(reason: string): SnapshotType {
    switch (reason) {
      case "MANUAL":
      case "MANUAL_TRIGGER":
        return "MANUAL";
      case "ADMIN_PREVIEW":
        return "ADMIN_PREVIEW";
      case "SCHEDULED_BACKUP":
        return "SCHEDULED";
      default:
        return "AUTO_ON_CHANGE";
    }
  }
}
