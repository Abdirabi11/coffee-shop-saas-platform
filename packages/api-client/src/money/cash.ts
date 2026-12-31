import { assertMinor } from "./money.ts";

// Null until enough has been handed over
export function changeDue(total: number, tendered: number): number | null {
    assertMinor(total, "total");
    assertMinor(tendered, "tendered");
    return tendered >= total ? tendered - total : null;
}

// US dollar notes, the only currency orders use
const NOTES = [100, 500, 1000, 2000, 5000, 10000];

// Amounts a customer is likely to hand over, smallest first: the exact total,
// then the total rounded up to each note. 12.34 gives 12.34, 13, 15, 20, 50, 100.
export function quickCashSuggestions(total: number): number[] {
    assertMinor(total, "total");
    if (total <= 0) return [];
    return [...new Set([total, ...NOTES.map((note) => Math.ceil(total / note) * note)])].sort((a, b) => a - b);
}
