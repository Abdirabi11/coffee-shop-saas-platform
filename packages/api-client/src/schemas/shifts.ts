import { StoreRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import { inside, zOpenEnum } from "./common.ts";

// The server gives neither their notes nor their type
export const storeShifts = inside("shifts", z.array(z.object({
    uuid: z.string(),
    userUuid: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    role: zOpenEnum(StoreRole),
    scheduledStart: z.string(),
    scheduledEnd: z.string(),
    status: z.string(), // never CANCELLED: those aren't listed
    requiredBreaks: z.int(),
    breakDuration: z.int(), // minutes
})));
export type Shift = z.output<typeof storeShifts>[number];

const some = z.array(z.unknown()).transform((shifts) => shifts.length);
// How many shifts start in each part of the day, on the store's clock: from
// 06:00, from 14:00, and from 22:00 until 06:00
export const shiftCoverage = inside("coverage", z.object({ morning: some, afternoon: some, evening: some }));

const instant = z.iso.datetime({ offset: true });
export const createShiftBody = z.object({
    storeUuid: z.uuid(),
    userUuid: z.uuid(),
    role: z.enum(StoreRole).optional(), // else their role at the store
    scheduledStart: instant,
    scheduledEnd: instant,
    requiredBreaks: z.int().min(0).max(10).optional(),
    breakDuration: z.int().min(0).max(240).optional(),
});
export const updateShiftBody = z.object({ role: z.enum(StoreRole).optional(), scheduledStart: instant.optional(), scheduledEnd: instant.optional() });
