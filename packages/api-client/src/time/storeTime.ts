import { DayOfWeek } from "@coffee-shop/shared-types";

// Everything here is on the store's clock (its IANA timezone), never the
// device's. An unknown zone counts as UTC, as on the server.

type Instant = Date | string | number; // the API sends ISO strings
type Zone = string | null | undefined;

const DAYS = Object.values(DayOfWeek); // from Sunday
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

function toDate(instant: Instant): Date {
    const date = new Date(instant);
    if (Number.isNaN(date.getTime())) throw new RangeError(`Not a date: ${instant}`);
    return date;
}

const clocks = new Map<string, Intl.DateTimeFormat>();

function clockOf(tz: Zone): Intl.DateTimeFormat {
    const zone = tz || "UTC";
    let clock = clocks.get(zone);
    if (!clock) {
        try {
            clock = new Intl.DateTimeFormat("en-US", {
                timeZone: zone, hourCycle: "h23",
                year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
            });
        } catch {
            clock = clockOf("UTC");
        }
        clocks.set(zone, clock);
    }
    return clock;
}

// The store's wall clock, as if it were UTC
function wallClock(at: number, tz: Zone): number {
    const parts = clockOf(tz).formatToParts(at);
    const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
    return Date.UTC(part("year"), part("month") - 1, part("day"), part("hour"), part("minute"), part("second"));
}

// The first instant of a calendar day, given as that date's UTC midnight
function startOfDay(midnight: number, tz: Zone): number {
    // The zone's offset a day earlier and a day later: they differ when the
    // clocks change in between, and then only one of them gives 00:00
    const candidates = [midnight - DAY, midnight + DAY].map((at) => midnight - (wallClock(at, tz) - at));
    const exact = candidates.filter((at) => wallClock(at, tz) === midnight);
    // None when the clocks skip 00:00: the day starts at the change
    return exact.length > 0 ? Math.min(...exact) : Math.max(...candidates);
}

export type StoreDay = {
    date: string; // YYYY-MM-DD, the form the API takes
    start: Date;
    end: Date; // the next day's start, not included
};

// The business day an instant falls in: midnight to midnight at the store,
// so 23 or 25 hours when the clocks change
export function storeDay(instant: Instant, tz: Zone): StoreDay {
    const wall = wallClock(toDate(instant).getTime(), tz);
    const midnight = Math.floor(wall / DAY) * DAY;
    return {
        date: new Date(midnight).toISOString().slice(0, 10),
        start: new Date(startOfDay(midnight, tz)),
        end: new Date(startOfDay(midnight + DAY, tz)),
    };
}

// The same for a calendar day at the store, YYYY-MM-DD
export function storeDayOf(date: string, tz: Zone): StoreDay {
    const midnight = toDate(`${date}T00:00:00Z`).getTime();
    return { date, start: new Date(startOfDay(midnight, tz)), end: new Date(startOfDay(midnight + DAY, tz)) };
}

// What the store's clock shows at an instant
export function storeClock(instant: Instant, tz: Zone): { date: string; time: string } {
    const wall = new Date(wallClock(toDate(instant).getTime(), tz)).toISOString();
    return { date: wall.slice(0, 10), time: wall.slice(11, 16) };
}

// The instant the store's clock shows a date (YYYY-MM-DD) and time (HH:mm).
// Null when it never does, as the clocks skip it going forward. A time that
// comes twice, as they go back, is the first of the two.
export function storeInstant(date: string, time: string, tz: Zone): Date | null {
    const wall = toDate(`${date}T${time}:00Z`).getTime();
    const exact = [wall - DAY, wall + DAY].map((at) => wall - (wallClock(at, tz) - at)).filter((at) => wallClock(at, tz) === wall);
    return exact.length > 0 ? new Date(Math.min(...exact)) : null;
}

export function formatInStoreTz(
    instant: Instant,
    tz: Zone,
    options: Omit<Intl.DateTimeFormatOptions, "timeZone"> = { dateStyle: "medium", timeStyle: "short" },
    locale?: string,
): string {
    const timeZone = clockOf(tz).resolvedOptions().timeZone;
    return new Intl.DateTimeFormat(locale, { ...options, timeZone }).format(toDate(instant));
}

// As in GET /api/pos/catalog. Its isAvailable, the manual switch, is separate:
// an item can be sold when that is on and isAvailableNow says so too.
export type Schedule = {
    availableFrom?: Instant | null;
    availableUntil?: Instant | null;
    availableDays?: readonly string[] | null;
    timeSlots?: ReadonlyArray<{ start: string; end: string }> | null; // "HH:mm"
};

// Mirrors MenuService.checkAvailability. From and until are instants; days
// and slots are the store's clock, both slot ends included. An empty list is
// no restriction.
export function isAvailableNow(schedule: Schedule, now: Instant, tz: Zone): boolean {
    const at = toDate(now);
    if (schedule.availableFrom != null && at < toDate(schedule.availableFrom)) return false;
    if (schedule.availableUntil != null && at > toDate(schedule.availableUntil)) return false;

    const wall = new Date(wallClock(at.getTime(), tz));
    const day = DAYS[wall.getUTCDay()];
    if (schedule.availableDays?.length && !schedule.availableDays.some((d) => d === day)) return false;

    if (schedule.timeSlots?.length) {
        const time = wall.toISOString().slice(11, 16);
        return schedule.timeSlots.some((slot) => time >= slot.start && time <= slot.end);
    }
    return true;
}
