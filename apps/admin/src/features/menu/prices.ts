import { parseMoneyInput } from "@coffee-shop/api-client";

export const WAYS = [["SET", "Set to"], ["UP", "Raise by"], ["DOWN", "Lower by"], ["UP_PERCENT", "Raise by %"], ["DOWN_PERCENT", "Lower by %"]] as const;
export type Way = (typeof WAYS)[number][0];

// A new price in cents, and what it was before rounding when that differs.
// Whole numbers all along: a percentage is counted in hundredths, as cents are.
export function newPrice(price: number, way: Way, typed: string): { price: number; exact?: string } | null {
    const by = parseMoneyInput(typed);
    if (by === null) return null;
    if (!way.endsWith("PERCENT")) {
        const next = way === "SET" ? by : way === "UP" ? price + by : price - by;
        return next < 0 ? null : { price: next };
    }
    const scaled = price * (way === "UP_PERCENT" ? 10_000 + by : 10_000 - by); // ten-thousandths of a cent
    if (scaled < 0 || !Number.isSafeInteger(scaled)) return null;
    const rounded = Math.floor((scaled + 5_000) / 10_000); // half a cent goes up
    if (scaled % 10_000 === 0) return { price: rounded };
    const digits = String(scaled).padStart(7, "0");
    return { price: rounded, exact: `${digits.slice(0, -6)}.${digits.slice(-6).replace(/0+$/, "")}` };
}
