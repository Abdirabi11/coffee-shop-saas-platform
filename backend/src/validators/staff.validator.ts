import { EmploymentStatus, StoreRole } from "@prisma/client";
import { z } from "zod";

// Stored in lower case: that is how password login looks it up
const email = z.string().trim().toLowerCase().email().max(254);

// role is checked against the caller's own rank by domain/auth/roleHierarchy.ts
// (ROLE_INVALID, ROLE_NOT_ASSIGNABLE)
export const inviteStaffSchema = z
    .object({
        email,
        role: z.string().min(1).max(50),
        storeUuids: z.array(z.string().uuid()).max(100).nullish().transform((uuids) => [...new Set(uuids ?? [])]),
        // Role at each of storeUuids; without it the tenant role decides
        storeRole: z.nativeEnum(StoreRole).nullish(),
    })
    .refine((v) => !v.storeRole || v.storeUuids.length > 0, {
        message: "storeRole needs at least one store in storeUuids",
        path: ["storeRole"],
    });

// PATCH /api/staff/:userUuid. The can* flags belong to the assignment at the
// store the request names, the other fields to the person.
export const updateStaffSchema = z.object({
    storeUuid: z.string().uuid().optional(),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    email: email.optional(),
    // Same format as signup (auth.validator.ts)
    phoneNumber: z.string().regex(/^\+?[1-9]\d{1,14}$/, "Invalid phone number format").optional(),
    employmentStatus: z.nativeEnum(EmploymentStatus).optional(),
    certifications: z.json().optional(),
    canAccessPOS: z.boolean().optional(),
    canOpenDrawer: z.boolean().optional(),
    canCloseDrawer: z.boolean().optional(),
});
