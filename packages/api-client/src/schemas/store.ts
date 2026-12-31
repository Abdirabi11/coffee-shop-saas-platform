import { DayOfWeek } from "@coffee-shop/shared-types";
import { z } from "zod";
import { inside, zDate, zDecimal, zTime } from "./common.ts";

// The server has no way to clear a text field: "" leaves it as it is
export const updateStoreBody = z.object({
    name: z.string().trim().min(1).max(120).optional(),
    city: z.string().trim().min(1).max(120).optional(),
    address: z.string().max(300).optional(),
    timezone: z.string().optional(), // IANA
    description: z.string().max(1000).optional(),
    phone: z.string().max(40).optional(),
    email: z.email().max(254).optional(),
    latitude: z.number().min(-90).max(90).nullable().optional(),
    longitude: z.number().min(-180).max(180).nullable().optional(),
});
export const createStoreBody = updateStoreBody.required({ name: true, city: true });

const rate = z.number().min(0).max(100).multipleOf(0.01, "At most 2 decimal places");
export const pricingBody = z
    .object({ taxRate: rate.optional(), serviceChargeRate: rate.optional() })
    .refine((body) => body.taxRate !== undefined || body.serviceChargeRate !== undefined, "Nothing to change");
export const deactivateBody = z.object({ reason: z.string().trim().min(3).max(500) });

const profile = z.object({
    uuid: z.string(),
    name: z.string(),
    slug: z.string(),
    description: z.string().nullable(),
    city: z.string(),
    address: z.string().nullable(),
    latitude: zDecimal.nullable(),
    longitude: zDecimal.nullable(),
    timezone: z.string(),
    phone: z.string().nullable(),
    email: z.string().nullable(),
    currency: z.string(),
    status: z.string(),
});
// Percent. Strings everywhere except when one store is read.
const withRates = profile.extend({ taxRate: zDecimal, serviceChargeRate: zDecimal });

export const savedStore = inside("data", withRates);
export const storeList = inside("data", z.array(withRates.extend({ isActive: z.boolean() })));
export const storeDetail = inside("data", profile.extend({
    taxRate: z.number(),
    serviceChargeRate: z.number(),
    isOpen: z.boolean(), // right now, by its hours
}));
export type StoreListItem = z.output<typeof storeList>[number];
export type StoreDetail = z.output<typeof storeDetail>;

export const pricing = inside("data", z.object({ storeUuid: z.string(), taxRate: z.number(), serviceChargeRate: z.number() }));
export const storeStatus = inside("data", z.object({ storeUuid: z.string(), operational: z.boolean() }));
export const openStatus = inside("data", z.object({ storeUuid: z.string(), isOpen: z.boolean() }));

const dayHours = z.object({
    dayOfWeek: z.enum(DayOfWeek),
    openTime: z.string().nullable(),
    closeTime: z.string().nullable(),
    isClosed: z.boolean(),
    is24Hours: z.boolean(),
});
export type DayHours = z.output<typeof dayHours>;
// Reading always gives all seven days, from Sunday; saving, the days sent
export const storeHours = inside("data", z.array(dayHours));
// As the server checks: "08:00" sorts before "17:00" as text too
const opens = (day: { openTime?: string | null; closeTime?: string | null }) =>
    !!day.openTime && !!day.closeTime && day.openTime < day.closeTime;
export const setHoursBody = z.object({
    schedule: z.array(z.object({
        dayOfWeek: z.enum(DayOfWeek),
        // Both within one day: closing after midnight isn't supported
        openTime: zTime.nullable(),
        closeTime: zTime.nullable(),
        isClosed: z.boolean(),
        is24Hours: z.boolean(),
    }).refine((day) => day.isClosed || day.is24Hours || opens(day), "Enter when it opens and, later that day, closes")).min(1).max(7),
});

const exception = z.object({
    uuid: z.string(),
    exceptionDate: z.string(), // midnight UTC of the store's calendar date
    name: z.string(),
    isClosed: z.boolean(),
    customHours: z.object({ openTime: z.string(), closeTime: z.string() }).nullable(),
}).transform(({ exceptionDate, ...rest }) => ({ ...rest, date: exceptionDate.slice(0, 10) }));
export type HourException = z.output<typeof exception>;
export const hourException = inside("data", exception);
export const hourExceptions = inside("data", z.array(exception));
export const addExceptionBody = z
    .object({
        exceptionDate: zDate,
        reason: z.string().trim().min(1).max(200),
        isClosed: z.boolean(),
        openTime: zTime.optional(),
        closeTime: zTime.optional(),
    })
    .refine((body) => body.isClosed || opens(body), "Enter when it opens and, later that day, closes");
