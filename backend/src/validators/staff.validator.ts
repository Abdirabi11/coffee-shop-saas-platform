import { EmploymentStatus, EmploymentType, ShiftStatus, ShiftType, StoreRole } from "@prisma/client";
import { z } from "zod";

// Stored in lower case: that is how password login looks it up
const email = z.string().trim().toLowerCase().email().max(254);

// Same format as signup (auth.validator.ts)
const phoneNumber = z.string().regex(/^\+?[1-9]\d{1,14}$/, "Invalid phone number format");
const payRate = z.number().int().min(0).max(1_000_000); // per hour, minor units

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
// store the request names, the other fields to the person. payRate is only for
// owners and tenant admins, and counts from the next clock-in.
export const updateStaffSchema = z.object({
    storeUuid: z.string().uuid().optional(),
    firstName: z.string().trim().min(1).max(100).optional(),
    lastName: z.string().trim().min(1).max(100).optional(),
    email: email.optional(),
    phoneNumber: phoneNumber.optional(),
    employmentStatus: z.nativeEnum(EmploymentStatus).optional(),
    certifications: z.json().optional(),
    canAccessPOS: z.boolean().optional(),
    canOpenDrawer: z.boolean().optional(),
    canCloseDrawer: z.boolean().optional(),
    payRate: payRate.optional(),
});

// POST /api/staff. Roles are checked like those of an invitation.
export const createStaffSchema = z.object({
    storeUuids: z.array(z.string().uuid()).min(1, "At least one store is required").max(100).transform((uuids) => [...new Set(uuids)]),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    phoneNumber,
    email: email.optional(),
    pin: z.string().regex(/^\d{4,6}$/, "PIN must be 4 to 6 digits"),
    password: z.string().min(8).max(128).optional(),
    role: z.string().optional(),
    storeRoles: z.record(z.string(), z.string()).optional(), // by store; CASHIER if left out
    employmentType: z.nativeEnum(EmploymentType).optional(),
    payRate: payRate.optional(),
    hireDate: z.iso.date().or(z.iso.datetime({ offset: true })).optional(),
    certifications: z.json().optional(),
});

// PATCH /api/staff/:userUuid/store-access/:storeUuid
export const updateStoreRoleSchema = z.object({ role: z.nativeEnum(StoreRole) });

// ── Shifts ──

const instant = z.iso.datetime({ offset: true });
const shiftFields = {
    role: z.nativeEnum(StoreRole).optional(),
    notes: z.string().max(1000).optional(),
};

export const createShiftSchema = z
    .object({
        ...shiftFields,
        storeUuid: z.string().uuid(),
        userUuid: z.string().uuid(),
        scheduledStart: instant,
        scheduledEnd: instant,
        shiftType: z.nativeEnum(ShiftType).optional(),
        requiredBreaks: z.number().int().min(0).max(10).optional(),
        breakDuration: z.number().int().min(0).max(240).optional(), // minutes
    })
    .refine((v) => new Date(v.scheduledEnd) > new Date(v.scheduledStart), {
        message: "A shift has to end after it starts",
        path: ["scheduledEnd"],
    });

export const updateShiftSchema = z.object({
    ...shiftFields,
    scheduledStart: instant.optional(),
    scheduledEnd: instant.optional(),
    status: z.nativeEnum(ShiftStatus).optional(),
});

// A calendar day at the store
export const shiftDaySchema = z.object({ date: z.iso.date("Use a date like 2026-03-08") });

export const pendingTimeEntriesSchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(100) });
