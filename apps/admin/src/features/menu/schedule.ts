import { type schemas, storeClock, storeDayOf } from "@coffee-shop/api-client";
import { DayOfWeek } from "@coffee-shop/shared-types";

export type Scheduled = Pick<schemas.CategoryListItem, "name" | "availableDays" | "timeSlots" | "availableFrom" | "availableUntil">;
type Slot = { start: string; end: string };
// As typed: dates and times on the store's clock
export type Draft = { days: string[]; slots: Slot[]; from: string; until: string };

const dateAt = (instant: string | null, timezone: string) => (instant ? storeClock(instant, timezone).date : "");
export const toDraft = (item: Scheduled, timezone: string): Draft => ({
    days: item.availableDays, slots: item.timeSlots ?? [], from: dateAt(item.availableFrom, timezone), until: dateAt(item.availableUntil, timezone),
});

// What the server takes, which is always the whole schedule
export function toSchedule({ days, slots, from, until }: Draft, item: Scheduled, timezone: string) {
    // A date that wasn't touched keeps its time of day, if it was given one
    const kept = (date: string, was: string | null) => (was && date === dateAt(was, timezone) ? new Date(was).toISOString() : undefined);
    return {
        availableDays: Object.values(DayOfWeek).filter((day) => days.includes(day)),
        timeSlots: slots,
        availableFrom: from ? kept(from, item.availableFrom) ?? storeDayOf(from, timezone).start.toISOString() : null,
        // Through the end of that day
        availableUntil: until ? kept(until, item.availableUntil) ?? new Date(storeDayOf(until, timezone).end.getTime() - 1).toISOString() : null,
    };
}

// The server compares times within one day, so it can't go past midnight.
// Both ends count, to the minute.
export const splitAtMidnight = ({ start, end }: Slot): Slot[] => [{ start, end: "23:59" }, ...(end === "00:00" ? [] : [{ start: "00:00", end }])];

export function problemOf({ slots, from, until }: Draft): string | undefined {
    if (slots.some(({ start, end }) => !start || !end)) return "Enter both times of each slot";
    if (slots.some(({ start, end }) => start === end)) return "A slot has to end after it starts";
    if (slots.some(({ start, end }) => start > end)) return "Split the slot that goes past midnight";
    if (from && until && from > until) return "The last day is before the first";
}
