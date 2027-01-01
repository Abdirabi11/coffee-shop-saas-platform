import { z } from "zod";

// A store's calendar day, YYYY-MM-DD; omitted: today where the store is
export const storeDaySchema = z.object({ date: z.iso.date().optional() });

export const reconciliationHistorySchema = z.object({
    days: z.coerce.number().int().min(1).max(366).default(30),
});

export const resolveVarianceSchema = z.object({
    resolutionNotes: z.string().trim().min(10, "Resolution notes must be at least 10 characters").max(1000),
    resolution: z.enum(["EXPLAINED", "CORRECTED", "ACCEPTED", "ESCALATED"]),
});
