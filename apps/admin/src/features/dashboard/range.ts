import { storeDay, storeDayOf } from "@coffee-shop/api-client";

const DAY = 86_400_000;
export const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);

// The last `days` days, today included, whole in every zone: the server takes
// one pair of instants for all stores, so from the earliest first day's start
// to the latest today's end
export function lastDays(days: number, now: string, timezones: string[]) {
    const todays = (timezones.length > 0 ? timezones : ["UTC"]).map((timezone) => {
        const today = storeDay(now, timezone);
        return { first: storeDayOf(addDays(today.date, 1 - days), timezone), today };
    });
    const of = (pick: (day: (typeof todays)[number]) => Date) => todays.map((day) => pick(day).getTime());
    const from = todays.map(({ first }) => first.date).sort()[0]!, to = todays.map(({ today }) => today.date).sort().at(-1)!;
    return { start: new Date(Math.min(...of(({ first }) => first.start))), end: new Date(Math.max(...of(({ today }) => today.end))), from, to };
}

// The server leaves out days without any payment or refund
export function everyDay<T extends { period: string }>(found: T[], from: string, to: string): Array<Partial<T> & { period: string }> {
    const all: Array<Partial<T> & { period: string }> = [];
    const byDay = new Map(found.map((day) => [day.period, day]));
    const dates = [from, to, ...byDay.keys()].sort();
    for (let date = dates[0]!; date <= dates.at(-1)!; date = addDays(date, 1)) all.push(byDay.get(date) ?? ({ period: date } as Partial<T> & { period: string }));
    return all;
}
