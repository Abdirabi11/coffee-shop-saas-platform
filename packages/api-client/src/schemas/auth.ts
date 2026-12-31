import { GlobalRole, StoreRole, TenantRole, TenantStatus } from "@coffee-shop/shared-types";
import { z } from "zod";
import { inside, zOpenEnum } from "./common.ts";

export const phoneNumber = z.string().regex(/^\+?[1-9]\d{1,14}$/, "Invalid phone number format");
const code = z.string().length(6, "The code has 6 digits");
// The server takes 8 characters or more, and at most 128 on an invitation
export const newPassword = z.string().min(8, "Use at least 8 characters").max(128);

// ── Requests ──

export const signupCodeBody = z.object({ phoneNumber });
export const signupBody = z.object({
    phoneNumber,
    code,
    name: z.string().min(2).max(100).optional(),
    firstName: z.string().max(100).optional(),
    lastName: z.string().max(100).optional(),
    email: z.email().optional(),
});
export const loginCodeBody = z.object({ phoneNumber });
export const loginWithCodeBody = z.object({ attemptUuid: z.uuid(), code });
export const loginWithPasswordBody = z
    .object({ email: z.email().optional(), phoneNumber: phoneNumber.optional(), password: z.string().min(1).max(1000) })
    .refine((body) => body.email || body.phoneNumber, "Enter an email or a phone number");
export const secondFactorBody = z.object({
    tempToken: z.string().min(1).max(200),
    code: z.string().min(1).max(20),
    isBackupCode: z.boolean().optional(),
});
export const changePasswordBody = z.object({ currentPassword: z.string().min(1).max(1000), newPassword });
export const setPasswordBody = z.object({ newPassword });
export const forgotPasswordBody = z.object({ email: z.email().max(254) });
export const resetPasswordBody = z.object({ token: z.string().min(1).max(200), newPassword });

// ── Answers ──

const user = z.object({
    uuid: z.string(),
    phoneNumber: z.string().nullable(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    role: zOpenEnum(GlobalRole),
});
export type SignedInUser = z.output<typeof user>;

export const tokens = z.object({ accessToken: z.string().min(1), refreshToken: z.string().min(1).optional() });

export const signedIn = tokens.extend({ user });
export const socialSignedIn = signedIn.extend({ isNewUser: z.boolean() });

// Either signed in, or a code from the authenticator app is needed first
export const loginResult = z.union([
    z.object({
        requires2FA: z.literal(true),
        tempToken: z.string(),
        user: z.object({ uuid: z.string(), name: z.string().nullable() }),
    }),
    signedIn.transform((answer) => ({ requires2FA: false as const, ...answer })),
]);

export const loginCodeSent = z.object({ attemptUuid: z.string() });

export const me = inside("data", z.object({
    uuid: z.string(),
    phoneNumber: z.string(),
    email: z.string().nullable(),
    name: z.string().nullable(),
    firstName: z.string(),
    lastName: z.string(),
    globalRole: zOpenEnum(GlobalRole),
    emailVerified: z.boolean(),
    has2FA: z.boolean(),
    // The active ones
    tenantUsers: z.array(z.object({
        uuid: z.string(),
        role: zOpenEnum(TenantRole),
        isOwner: z.boolean(),
        tenant: z.object({ uuid: z.string(), name: z.string(), slug: z.string(), status: zOpenEnum(TenantStatus) }),
        // Every store for the owner and tenant admins, who are ADMIN at each,
        // closed ones included; for others the ones they are assigned to
        stores: z.array(z.object({ uuid: z.string(), name: z.string(), role: zOpenEnum(StoreRole), timezone: z.string() })),
    })),
}).transform(({ tenantUsers, ...account }) => ({ ...account, memberships: tenantUsers })));
export type Me = z.output<typeof me>;
export type Membership = Me["memberships"][number];

export const verifiedEmail = inside("user", z.object({ uuid: z.string(), email: z.string().nullable(), emailVerified: z.boolean() }));

export const twoFactorSetup = inside("data", z.object({
    secret: z.string(),
    qrCode: z.string(), // a data: URL
    backupCodes: z.array(z.string()), // shown this once
}));

const device = {
    uuid: z.string(),
    deviceName: z.string().nullable(),
    deviceType: z.string(),
    deviceOS: z.string().nullable(),
    deviceBrowser: z.string().nullable(),
};
export const sessions = inside("data", z.array(z.object({
    ...device,
    ipAddress: z.string(),
    lastActivityAt: z.string(),
    createdAt: z.string(),
})));
export const devices = inside("data", z.array(z.object({ ...device, trusted: z.boolean(), lastSeenAt: z.string() })));
// sessionsMatched false: the device could not be tied to its sessions, so
// they go on until ended from the session list
export const deviceRevoked = inside("data", z.object({ sessionsMatched: z.boolean(), sessionsRevoked: z.number() }));
