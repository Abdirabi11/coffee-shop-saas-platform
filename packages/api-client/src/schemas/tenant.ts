import { StoreRole, TenantRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import { newPassword, phoneNumber } from "./auth.ts";
import { inside, zOpenEnum } from "./common.ts";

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

export const staffProfile = inside("profile", z.object({
    uuid: z.string(),
    firstName: z.string(),
    lastName: z.string(),
    email: z.string().nullable(),
    phoneNumber: z.string(),
    // Assignments in this tenant
    userStores: z.array(z.object({
        role: zOpenEnum(StoreRole),
        isPrimary: z.boolean(),
        store: z.object({ uuid: z.string(), name: z.string() }),
    })),
}).transform(({ userStores, ...person }) => ({ ...person, stores: userStores })));
export type StaffProfile = z.output<typeof staffProfile>;

// Everyone with a membership, which includes customers who have ordered
export const members = inside("data", z.array(z.object({ uuid: z.string(), role: zOpenEnum(TenantRole) })));

// Newest first, for the whole business
export const auditLog = inside("data", z.array(z.object({ action: z.string(), storeUuid: z.string().nullable(), createdAt: z.string() })));

export const terminals = inside("data", z.object({
    terminals: z.array(z.object({ uuid: z.string(), name: z.string(), revokedAt: z.string().nullable() })),
}).transform(({ terminals }) => terminals));
