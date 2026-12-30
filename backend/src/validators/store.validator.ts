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
