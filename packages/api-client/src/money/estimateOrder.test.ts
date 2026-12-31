import { describe, expect, it } from "vitest";
import { estimateOrder } from "./estimateOrder.ts";
// From the backend: backend/scripts/export-pricing-goldens.ts
import goldens from "./pricing-goldens.json";

const rates = { taxRate: 5, serviceChargeRate: 0 };

describe("estimateOrder", () => {
    it.each(goldens)("matches the backend: $name", ({ cart, rates, expected }) => {
        expect(estimateOrder(cart, rates)).toEqual(expected);
    });

    it("covers a cart where multiplying before dividing would be a cent off", () => {
        const differs = goldens.filter(
            ({ rates, expected }) => Math.round((expected.subtotal * rates.taxRate) / 100) !== expected.taxAmount
        );
        expect(differs.length).toBeGreaterThan(0);
    });

    it("an empty cart costs nothing", () => {
        expect(estimateOrder([], rates)).toEqual({ subtotal: 0, taxAmount: 0, serviceCharge: 0, totalAmount: 0 });
    });

    it.each([
        ["a fractional price", [{ basePrice: 4.5, quantity: 1 }]],
        ["a fractional modifier", [{ basePrice: 450, quantity: 1, modifiers: [{ extraCost: 0.5 }] }]],
        ["NaN", [{ basePrice: Number.NaN, quantity: 1 }]],
        ["no quantity", [{ basePrice: 450, quantity: 0 }]],
        ["half a quantity", [{ basePrice: 450, quantity: 1.5 }]],
        ["a negative modifier quantity", [{ basePrice: 450, quantity: 1, modifiers: [{ extraCost: 50, quantity: -1 }] }]],
    ])("refuses %s", (_name, cart) => {
        expect(() => estimateOrder(cart, rates)).toThrow(RangeError);
    });

    it("refuses a rate that isn't a percentage", () => {
        const cart = [{ basePrice: 450, quantity: 1 }];
        expect(() => estimateOrder(cart, { taxRate: Number.NaN, serviceChargeRate: 0 })).toThrow(RangeError);
        expect(() => estimateOrder(cart, { taxRate: 5, serviceChargeRate: -1 })).toThrow(RangeError);
    });
});
