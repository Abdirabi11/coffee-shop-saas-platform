import { DayOfWeek } from "@prisma/client";
import { z } from "zod";

// A percentage as stored on Store: 5 means 5%
const percent = z
    .number()
    .min(0)
    .max(100)
    .multipleOf(0.01, "At most 2 decimal places");

export const deactivateStoreSchema = z.object({
    reason: z.string().trim().min(3).max(500),
});

export const storePricingSchema = z
    .object({
        taxRate: percent.optional(),
        serviceChargeRate: percent.optional(),
    })
    .refine((v) => v.taxRate !== undefined || v.serviceChargeRate !== undefined, {
        message: "taxRate or serviceChargeRate is required",
    });

// isStoreOpen compares these as text, so "8:00" or "25:00" would be wrong
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Use HH:mm, from 00:00 to 23:59");

// The opening window of an open day. Both ends are on the same day: hours past
// midnight aren't supported, and a day set that way would never open.
function checkWindow(day: { openTime?: string | null; closeTime?: string | null }, ctx: z.RefinementCtx) {
    const issue = (field: string, message: string) => ctx.addIssue({ code: "custom", path: [field], message });
    if (!day.openTime) issue("openTime", "An open day needs an opening time");
    if (!day.closeTime) issue("closeTime", "An open day needs a closing time");
    if (day.openTime && day.closeTime && day.openTime >= day.closeTime) {
        issue("closeTime", "Closing time must be after opening time");
    }
}

export const storeHoursSchema = z
    .object({
        dayOfWeek: z.nativeEnum(DayOfWeek),
        openTime: time.nullish(),
        closeTime: time.nullish(),
        isClosed: z.boolean().optional(),
        is24Hours: z.boolean().optional(),
    })
    .superRefine((day, ctx) => {
        if (!day.isClosed && !day.is24Hours) checkWindow(day, ctx);
    });
export type DayHours = z.output<typeof storeHoursSchema>;

export const storeBulkHoursSchema = z.object({ schedule: z.array(storeHoursSchema).min(1).max(7) });

export const storeExceptionSchema = z
    .object({
        // The store's calendar date. With a time it would miss that day's lookup.
        exceptionDate: z.iso.date(),
        reason: z.string().trim().min(1).max(200),
        isClosed: z.boolean().default(true),
        openTime: time.optional(),
        closeTime: time.optional(),
    })
    .superRefine((day, ctx) => {
        if (!day.isClosed) checkWindow(day, ctx);
    });
