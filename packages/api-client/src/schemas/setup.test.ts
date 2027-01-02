import { describe, expect, it } from "vitest";
import { createProductBody, optionGroups, plans, terminals } from "./index.ts";

describe("plans", () => {
    const price = (interval: string, amount: number, more: object = {}) => ({ interval, intervalCount: 1, amount, currency: "USD", isDefault: false, ...more });
    const read = (prices: object[], quotas: object[] = []) =>
        plans.parse({ success: true, plans: [{ uuid: "p", name: "Starter", tagline: null, description: null, prices, quotas }] })[0];

    it("have the monthly price, the default one first", () => {
        expect(read([price("YEARLY", 9900, { isDefault: true }), price("MONTHLY", 2500, { intervalCount: 3 }), price("MONTHLY", 999)])?.monthly).toEqual({ amount: 999, currency: "USD" });
        expect(read([price("MONTHLY", 999), price("MONTHLY", 899, { isDefault: true })])?.monthly?.amount).toBe(899);
        expect(read([price("YEARLY", 9900)])?.monthly).toBeNull();
    });

    it("have the limits that are enforced, and leave out the rest", () => {
        const quotas = [{ quotaKey: "maxStores", limit: 1, limitType: "HARD" }, { quotaKey: "maxStaff", limit: 5, limitType: "SOFT" }, { quotaKey: "maxOrders", limit: 9, limitType: "HARD" }];
        expect(read([], quotas)?.limits).toEqual({ maxStores: 1 });
    });
});

it("an option group says how many products have it", () => {
    const group = { uuid: "g", name: "Size", isActive: true, selectionType: "SINGLE", minSelections: 1, maxSelections: null, options: [{ uuid: "o", name: "Large", extraCost: 100, order: 0, isActive: true, isAvailable: true }] };
    expect(optionGroups.parse({ success: true, optionGroups: [{ ...group, _count: { productLinks: 3 } }] })).toEqual([{ ...group, productCount: 3 }]);
});

it("terminals come out of their wrapper", () => {
    const till = { uuid: "t", name: "Till 1", lastSeenAt: null, revokedAt: null, createdAt: "2027-01-01T09:00:00.000Z" };
    expect(terminals.parse({ success: true, data: { terminals: [till] } })).toEqual([till]);
});

it("a price is sent in whole cents", () => {
    const id = "5b0c8f0e-3f1e-4a53-9a52-6d5d0c5f1a11";
    expect(createProductBody.safeParse({ storeUuid: id, categoryUuid: id, name: "Latte", basePrice: 4.5 }).success).toBe(false);
});
