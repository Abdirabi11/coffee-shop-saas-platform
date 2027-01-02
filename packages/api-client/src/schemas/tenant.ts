import { StoreRole, TenantRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import { newPassword, phoneNumber } from "./auth.ts";
import { inside, zMinor, zOpenEnum } from "./common.ts";

export const createTenantBody = z.object({
    name: z.string().trim().min(1).max(120),
    email: z.email().max(254).optional(), // required if the account has none
    phone: z.string().max(40).optional(),
    businessName: z.string().max(200).optional(),
    industry: z.string().max(80).optional(),
});
export const createdTenant = inside("data", z.object({
    tenant: z.object({ uuid: z.string(), name: z.string(), slug: z.string(), email: z.string() }),
    membership: z.object({ uuid: z.string(), role: zOpenEnum(TenantRole) }),
}));

export const inviteBody = z
    .object({
        email: z.email().max(254),
        role: z.enum(TenantRole),
        storeUuids: z.array(z.uuid()).max(100).optional(),
        storeRole: z.enum(StoreRole).optional(), // at each of storeUuids
    })
    .refine((body) => !body.storeRole || body.storeUuids?.length, { message: "Choose at least one store", path: ["storeUuids"] });

const invitationFields = z.object({
    uuid: z.string(),
    email: z.string(),
    role: zOpenEnum(TenantRole),
    storeRole: zOpenEnum(StoreRole).nullable(),
    storeAccess: z.array(z.string()).nullable(),
    status: z.string(),
    expiresAt: z.string(),
    createdAt: z.string(),
}).transform(({ storeAccess, ...invitation }) => ({ ...invitation, storeUuids: storeAccess ?? [] }));
export type Invitation = z.output<typeof invitationFields>;
export const invitation = inside("data", invitationFields);
// Pending ones, also those past expiresAt
export const invitations = inside("data", z.array(invitationFields));

const invitationToken = z.string().regex(/^[0-9a-f]{64}$/, "Invalid invitation link");
export const acceptInvitationBody = z.object({ token: invitationToken });
export const acceptWithNewAccountBody = acceptInvitationBody.extend({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    phoneNumber,
    password: newPassword,
});
export const acceptedInvitation = inside("data", z.object({
    tenantUuid: z.string(),
    role: zOpenEnum(TenantRole),
    storeUuids: z.array(z.string()),
    user: z.object({ uuid: z.string(), email: z.string().nullable(), firstName: z.string(), lastName: z.string() }),
}));

const tillAccess = { canAccessPOS: z.boolean(), canOpenDrawer: z.boolean(), canCloseDrawer: z.boolean() };

export const staffProfile = inside("profile", z.object({
    uuid: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.string().nullable(),
    phoneNumber: z.string(),
    employmentStatus: z.string().nullable(),
    hireDate: z.string().nullable(),
    hasPin: z.boolean(),
    // Their membership; none once they have left. payRate is only there for
    // whoever may see it, and null while it isn't set.
    tenantUsers: z.array(z.object({ role: zOpenEnum(TenantRole), payRate: zMinor.nullable().optional() })),
    // Assignments in this tenant
    userStores: z.array(z.object({
        ...tillAccess,
        role: zOpenEnum(StoreRole),
        isPrimary: z.boolean(),
        store: z.object({ uuid: z.string(), name: z.string() }),
    })),
}).transform(({ userStores, tenantUsers, ...person }) => ({ ...person, member: tenantUsers[0], stores: userStores })));
export type StaffProfile = z.output<typeof staffProfile>;

// Who works, or worked, at one store
export const storeStaff = inside("staff", z.array(z.object({
    ...tillAccess,
    userUuid: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    phoneNumber: z.string(),
    email: z.string().nullable(),
    role: zOpenEnum(StoreRole),
    isActive: z.boolean(), // false: no longer at this store
    employmentStatus: z.string().nullable(),
    hasPin: z.boolean(),
})));

// Who is clocked in at a store. The answer also has pay, which goes no further.
export const clockedIn = inside("entries", z.array(z.object({
    userUuid: z.string(),
    clockInAt: z.string(),
    breakEntries: z.array(z.object({ uuid: z.string() })), // only one still going
}).transform(({ breakEntries, ...entry }) => ({ ...entry, onBreak: breakEntries.length > 0 }))));

export const pin = z.string().regex(/^\d{4,6}$/, "A PIN has 4 to 6 digits");
export const createStaffBody = z.object({
    storeUuid: z.uuid(), // where the caller's permission is checked
    storeUuids: z.array(z.uuid()).min(1, "Choose at least one store"),
    storeRoles: z.record(z.string(), z.enum(StoreRole)),
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    phoneNumber,
    pin,
    payRate: zMinor.min(0).optional(),
});
export const createdStaff = inside("user", z.object({ uuid: z.string(), firstName: z.string(), lastName: z.string() }));
// The till flags are those at storeUuid
export const updateStaffBody = z.object({
    storeUuid: z.uuid(),
    canAccessPOS: z.boolean().optional(),
    canOpenDrawer: z.boolean().optional(),
    canCloseDrawer: z.boolean().optional(),
    payRate: zMinor.min(0).optional(), // per hour
});
export const terminated = inside("revoked", z.object({
    timeEntriesClosed: z.int(),
    drawersClosed: z.int(),
    shiftsCancelled: z.int(),
}));

// Everyone with a membership, which includes customers who have ordered
export const members = inside("data", z.array(z.object({
    uuid: z.string(),
    userUuid: z.string(),
    role: zOpenEnum(TenantRole),
    user: z.object({ name: z.string().nullable(), email: z.string().nullable(), phoneNumber: z.string() }),
})));

// Newest first, for the whole business
export const auditLog = inside("data", z.array(z.object({ action: z.string(), storeUuid: z.string().nullable(), createdAt: z.string() })));

export const terminals = inside("data", z.object({
    terminals: z.array(z.object({ uuid: z.string(), name: z.string(), lastSeenAt: z.string().nullable(), revokedAt: z.string().nullable(), createdAt: z.string() })),
}).transform(({ terminals }) => terminals));
