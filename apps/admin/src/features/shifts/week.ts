import { formatInStoreTz, type schemas, storeClock, storeDayOf, storeInstant } from "@coffee-shop/api-client";

// Dates here are calendar days at the store, YYYY-MM-DD; their arithmetic has
// no clock in it

const midnight = (date: string) => Date.parse(`${date}T00:00:00Z`);
export const addDays = (date: string, days: number) => new Date(midnight(date) + days * 86_400_000).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((midnight(to) - midnight(from)) / 86_400_000);
export const mondayOf = (date: string) => addDays(date, -((new Date(midnight(date)).getUTCDay() + 6) % 7));
export const weekOf = (monday: string) => Array.from({ length: 7 }, (_, i) => addDays(monday, i));
export const dayName = (date: string, options: Intl.DateTimeFormatOptions = { weekday: "short", day: "numeric", month: "short" }) => formatInStoreTz(midnight(date), "UTC", options);
// The week in the address, or this one
export const mondayFrom = (given: string | null, timezone: string) => {
    const valid = given && /^\d{4}-\d\d-\d\d$/.test(given) && !Number.isNaN(midnight(given)) && addDays(given, 0) === given;
    return mondayOf(valid ? given : storeClock(Date.now(), timezone).date);
};

// 24, or 23 or 25 when the clocks change
export const hoursIn = (date: string, timezone: string) => {
    const { start, end } = storeDayOf(date, timezone);
    return (end.getTime() - start.getTime()) / 3_600_000;
};

type Times = { start: Date; end: Date };

// What is typed for a day: an end that isn't after the start is the next day's
export function timesOn(date: string, from: string, to: string, timezone: string): Times | { problem: string } {
    if (!from || !to) return { problem: "Enter both times" };
    if (from === to) return { problem: "The two times are the same" };
    const start = storeInstant(date, from, timezone);
    const end = storeInstant(to < from ? addDays(date, 1) : date, to, timezone);
    const skipped = !start ? from : !end ? to : null;
    return start && end ? { start, end } : { problem: `There is no ${skipped} that night: the clocks go forward` };
}

export const lengthOf = ({ start, end }: Times) => {
    const minutes = Math.round((end.getTime() - start.getTime()) / 60_000);
    return `${Math.floor(minutes / 60)} h${minutes % 60 ? ` ${minutes % 60} min` : ""}`;
};

// The same times on the clock a week later, which is not 7 × 24 hours later
// when the clocks change in between
export function aWeekLater({ scheduledStart, scheduledEnd }: Pick<schemas.Shift, "scheduledStart" | "scheduledEnd">, timezone: string): Times | { problem: string } {
    const from = storeClock(scheduledStart, timezone), to = storeClock(scheduledEnd, timezone);
    const start = storeInstant(addDays(from.date, 7), from.time, timezone);
    const end = storeInstant(addDays(to.date, 7), to.time, timezone);
    if (!start || !end) return { problem: `There is no ${start ? to.time : from.time} that night: the clocks go forward` };
    // Within the hour that comes twice, the end could fall before the start
    return end > start ? { start, end } : { problem: "It falls in the hour that comes twice: add it by hand" };
}
export const daysLater = (shift: schemas.Shift, timezone: string) => daysBetween(storeClock(shift.scheduledStart, timezone).date, storeClock(shift.scheduledEnd, timezone).date);
