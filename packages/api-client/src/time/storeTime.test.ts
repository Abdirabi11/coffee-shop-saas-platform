import { describe, expect, it } from "vitest";
import { formatInStoreTz, isAvailableNow, storeClock, storeDay, storeDayOf, storeInstant } from "./storeTime.ts";

const MOGADISHU = "Africa/Mogadishu"; // +03:00, no clock changes
const ISTANBUL = "Europe/Istanbul"; // +03:00, no clock changes since 2016
const NEW_YORK = "America/New_York"; // -05:00, -04:00 in summer

const day = (instant: string, tz: string) => {
    const { date, start, end } = storeDay(instant, tz);
    return [date, start.toISOString(), end.toISOString(), (end.getTime() - start.getTime()) / 3_600_000];
};

describe("storeInstant", () => {
    const at = (date: string, time: string, tz = NEW_YORK) => storeInstant(date, time, tz)?.toISOString();
    it("follows the store's clock across a change", () => {
        expect([at("2026-03-07", "08:00"), at("2026-03-08", "08:00")]).toEqual(["2026-03-07T13:00:00.000Z", "2026-03-08T12:00:00.000Z"]);
        expect([at("2026-10-31", "08:00"), at("2026-11-01", "08:00")]).toEqual(["2026-10-31T12:00:00.000Z", "2026-11-01T13:00:00.000Z"]);
        expect(at("2026-06-30", "00:00", MOGADISHU)).toBe("2026-06-29T21:00:00.000Z");
    });
    it("has none for a skipped time, and the first of a repeated one", () => {
        expect([at("2026-03-08", "01:59"), at("2026-03-08", "02:30"), at("2026-03-08", "03:00")]).toEqual(["2026-03-08T06:59:00.000Z", undefined, "2026-03-08T07:00:00.000Z"]);
        expect(at("2026-11-01", "01:30")).toBe("2026-11-01T05:30:00.000Z");
    });
    it("is undone by storeClock", () => {
        for (const time of ["00:00", "03:00", "23:30"]) expect(storeClock(storeInstant("2026-03-08", time, NEW_YORK)!, NEW_YORK)).toEqual({ date: "2026-03-08", time });
    });
});

describe("storeDay", () => {
    it.each([MOGADISHU, ISTANBUL])("%s: the day changes at 21:00 UTC", (tz) => {
        expect(day("2026-06-30T20:59:59.999Z", tz)).toEqual(["2026-06-30", "2026-06-29T21:00:00.000Z", "2026-06-30T21:00:00.000Z", 24]);
        expect(day("2026-06-30T21:00:00Z", tz)).toEqual(["2026-07-01", "2026-06-30T21:00:00.000Z", "2026-07-01T21:00:00.000Z", 24]);
    });

    it("New York: 23 hours when the clocks go forward", () => {
        const expected = ["2026-03-08", "2026-03-08T05:00:00.000Z", "2026-03-09T04:00:00.000Z", 23];
        expect(day("2026-03-08T05:00:00Z", NEW_YORK)).toEqual(expected); // 00:00
        expect(day("2026-03-08T07:00:00Z", NEW_YORK)).toEqual(expected); // 03:00, just after
        expect(day("2026-03-09T03:59:59Z", NEW_YORK)).toEqual(expected); // 23:59
        expect(day("2026-03-08T04:59:59Z", NEW_YORK)[0]).toBe("2026-03-07");
        expect(day("2026-03-09T04:00:00Z", NEW_YORK)[3]).toBe(24);
    });

    it("New York: 25 hours when they go back", () => {
        const expected = ["2026-11-01", "2026-11-01T04:00:00.000Z", "2026-11-02T05:00:00.000Z", 25];
        expect(day("2026-11-01T05:30:00Z", NEW_YORK)).toEqual(expected); // 01:30, the first time
        expect(day("2026-11-01T06:30:00Z", NEW_YORK)).toEqual(expected); // 01:30 again
        expect(day("2026-11-02T04:59:59Z", NEW_YORK)).toEqual(expected);
    });

    it("a day whose midnight doesn't exist starts at the change", () => {
        // Cairo goes from 00:00 to 01:00
        expect(day("2026-04-24T12:00:00Z", "Africa/Cairo")).toEqual(["2026-04-24", "2026-04-23T22:00:00.000Z", "2026-04-24T21:00:00.000Z", 23]);
    });

    it("is the same day when asked for by its date", () => {
        for (const date of ["2026-03-08", "2026-11-01", "2026-06-30"]) {
            const named = storeDayOf(date, NEW_YORK);
            expect(named).toEqual(storeDay(named.start, NEW_YORK));
            expect(named.date).toBe(date);
        }
    });

    it("an unknown zone is UTC, and a bad date throws", () => {
        expect(day("2026-06-30T21:00:00Z", "Mars/Olympus")[0]).toBe("2026-06-30");
        expect(storeDay("2026-06-30T21:00:00Z", null).date).toBe("2026-06-30");
        expect(() => storeDay("soon", MOGADISHU)).toThrow(RangeError);
    });
});

describe("formatInStoreTz", () => {
    it("shows the store's clock", () => {
        const time = { hour: "2-digit", minute: "2-digit", hourCycle: "h23" } as const;
        expect(formatInStoreTz("2026-01-15T21:30:00Z", MOGADISHU, time, "en-GB")).toBe("00:30");
        expect(formatInStoreTz("2026-01-15T21:30:00Z", NEW_YORK, time, "en-GB")).toBe("16:30");
        expect(formatInStoreTz("2026-07-15T21:30:00Z", NEW_YORK, time, "en-GB")).toBe("17:30");
        expect(formatInStoreTz("2026-07-15T21:30:00Z", ISTANBUL, undefined, "en-GB")).toBe("16 Jul 2026, 00:30");
    });
});

describe("isAvailableNow", () => {
    const at = "2026-07-15T21:30:00Z"; // Wednesday; Thursday 00:30 in Mogadishu
    const lunch = { timeSlots: [{ start: "11:00", end: "14:00" }] };

    it("nothing set, or empty lists: always", () => {
        expect(isAvailableNow({}, at, MOGADISHU)).toBe(true);
        expect(isAvailableNow({ availableDays: [], timeSlots: [], availableFrom: null, availableUntil: null }, at, MOGADISHU)).toBe(true);
        expect(isAvailableNow({ availableDays: null, timeSlots: null }, at, MOGADISHU)).toBe(true);
    });

    it("days are the store's", () => {
        expect(isAvailableNow({ availableDays: ["THURSDAY"] }, at, MOGADISHU)).toBe(true);
        expect(isAvailableNow({ availableDays: ["WEDNESDAY"] }, at, MOGADISHU)).toBe(false);
        expect(isAvailableNow({ availableDays: ["WEDNESDAY"] }, at, NEW_YORK)).toBe(true);
    });

    it("both ends of a slot count, to the end of that minute", () => {
        const mogadishu = (utc: string) => isAvailableNow(lunch, `2026-07-15T${utc}Z`, MOGADISHU);
        expect(["07:59:59", "08:00:00", "11:00:59.999", "11:01:00"].map(mogadishu)).toEqual([false, true, true, false]);
    });

    it("any slot will do", () => {
        const slots = { timeSlots: [...lunch.timeSlots, { start: "00:00", end: "01:00" }] };
        expect(isAvailableNow(slots, at, MOGADISHU)).toBe(true);
        expect(isAvailableNow(slots, at, NEW_YORK)).toBe(false);
    });

    it("New York: a slot keeps to the wall clock when the clocks change", () => {
        const check = (utc: string) => isAvailableNow(lunch, utc, NEW_YORK);
        expect(["2026-03-07T15:30:00Z", "2026-03-07T16:00:00Z"].map(check)).toEqual([false, true]);
        expect(["2026-03-08T14:59:00Z", "2026-03-08T15:00:00Z"].map(check)).toEqual([false, true]);
        expect(["2026-10-31T15:00:00Z", "2026-11-01T15:00:00Z", "2026-11-01T16:00:00Z"].map(check)).toEqual([true, false, true]);
    });

    it("from and until are instants, both included", () => {
        const window = { availableFrom: "2026-07-15T21:30:00.000Z", availableUntil: "2026-07-15T22:00:00.000Z" };
        const check = (time: string) => isAvailableNow(window, `2026-07-15T${time}Z`, MOGADISHU);
        expect(["21:29:59.999", "21:30:00", "22:00:00", "22:00:00.001"].map(check)).toEqual([false, true, true, false]);
    });
});
