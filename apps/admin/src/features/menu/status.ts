import { isAvailableNow, type schemas } from "@coffee-shop/api-client";

type Offered = Pick<schemas.CategoryListItem, "isActive" | "isAvailable" | "availableDays" | "timeSlots" | "availableFrom" | "availableUntil">;

// What keeps it from being sold at that moment, its own doing first. Null when
// nothing does.
export function statusOf(product: Offered, category: Offered, now: number, timezone: string): string | null {
    for (const [what, whose] of [[product, ""], [category, " (whole category)"]] as const) {
        if (!what.isActive) return `Hidden${whose}`;
        if (!what.isAvailable) return `Sold out${whose}`;
        if (!isAvailableNow(what, now, timezone)) return `Outside its schedule${whose}`;
    }
    return null;
}

// New products all have the same place, and the server gives those in any
// order, another one after each change: rows would move under the finger
export const inOrder = <T extends { order: number; name: string }>(list: readonly T[]) => [...list].sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));

// The server would make one from the name by itself, but then a name without
// a-z comes out empty, and so does the next one. Renaming doesn't change it.
export function freeSlug(name: string, taken: readonly string[]): string {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "category";
    let slug = base;
    for (let n = 2; taken.includes(slug); n++) slug = `${base}-${n}`;
    return slug;
}

// For an input: formatMoney's sign and commas can't be typed back
export const asInput = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;
