import { assertMinor } from "./money.ts";

export type CartLine = {
    basePrice: number;
    quantity: number;
    modifiers?: ReadonlyArray<{ extraCost: number; quantity?: number }>;
};

// Percentages, as on the store: 5 means 5%
export type StoreRates = { taxRate: number; serviceChargeRate: number };

export type OrderEstimate = { subtotal: number; taxAmount: number; serviceCharge: number; totalAmount: number };

function assertQuantity(quantity: number): void {
    if (!Number.isSafeInteger(quantity) || quantity < 1) throw new RangeError(`quantity must be a whole number above 0, got ${quantity}`);
}

function percentOf(amount: number, rate: number): number {
    if (!Number.isFinite(rate) || rate < 0) throw new RangeError(`rate must be a percentage, got ${rate}`);
    // Divide first, as the backend does: amount * rate / 100 can round the
    // other way on half a cent
    return Math.round(amount * (rate / 100));
}

// What the backend's OrderPricingService will charge. Show it as an estimate
// until the server has answered (docs/plan/RULES.md F9).
export function estimateOrder(cart: readonly CartLine[], rates: StoreRates): OrderEstimate {
    let subtotal = 0;
    for (const line of cart) {
        assertMinor(line.basePrice, "basePrice");
        assertQuantity(line.quantity);
        let unit = line.basePrice;
        for (const { extraCost, quantity = 1 } of line.modifiers ?? []) {
            assertMinor(extraCost, "extraCost");
            assertQuantity(quantity);
            unit += extraCost * quantity;
        }
        subtotal += unit * line.quantity;
    }
    assertMinor(subtotal, "subtotal");

    const taxAmount = percentOf(subtotal, rates.taxRate);
    const serviceCharge = percentOf(subtotal, rates.serviceChargeRate);
    return { subtotal, taxAmount, serviceCharge, totalAmount: subtotal + taxAmount + serviceCharge };
}
