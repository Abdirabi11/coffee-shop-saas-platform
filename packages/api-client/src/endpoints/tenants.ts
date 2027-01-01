import { StoreRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import { defineEndpoint } from "../http/client.ts";
import { zDone } from "../schemas/common.ts";
import * as s from "../schemas/tenant.ts";

export const tenants = {
    // The caller becomes its owner; one per person. Next: a subscription.
    create: defineEndpoint({ method: "POST", path: "/api/tenant", scope: "user", body: s.createTenantBody, response: s.createdTenant }),
    auditLog: defineEndpoint({ method: "GET", path: "/api/tenant/security/audit-logs", scope: "tenant", query: z.object({ limit: z.int().min(1) }), response: s.auditLog }),
    members: defineEndpoint({ method: "GET", path: "/api/tenant/staff", scope: "tenant", response: s.members }),
};

export const invitations = {
    list: defineEndpoint({ method: "GET", path: "/api/tenant/staff/invitations", scope: "tenant", response: s.invitations }),
    invite: defineEndpoint({ method: "POST", path: "/api/tenant/staff/invite", scope: "tenant", body: s.inviteBody, response: s.invitation }),
    revoke: defineEndpoint({ method: "DELETE", path: "/api/tenant/staff/invitations/:invitationUuid", scope: "tenant", response: zDone }),
    // Creates the account but doesn't sign in
    acceptWithNewAccount: defineEndpoint({ method: "POST", path: "/api/invitations/accept", scope: "public", body: s.acceptWithNewAccountBody, response: s.acceptedInvitation }),
    accept: defineEndpoint({ method: "POST", path: "/api/invitations/accept/existing", scope: "user", body: s.acceptInvitationBody, response: s.acceptedInvitation }),
};

export const staff = {
    // Anyone may read their own
    profile: defineEndpoint({ method: "GET", path: "/api/staff/:userUuid", scope: "tenant", response: s.staffProfile }),
    atStore: defineEndpoint({ method: "GET", path: "/api/staff/store/:storeUuid", scope: "tenant", query: z.object({ includeInactive: z.boolean().optional() }), response: s.storeStaff }),
    clockedIn: defineEndpoint({ method: "GET", path: "/api/staff/time-entry/active/:storeUuid", scope: "tenant", response: s.clockedIn }),
    create: defineEndpoint({ method: "POST", path: "/api/staff", scope: "tenant", body: s.createStaffBody, response: s.createdStaff }),
    update: defineEndpoint({ method: "PATCH", path: "/api/staff/:userUuid", scope: "tenant", body: s.updateStaffBody, response: zDone }),
    // Also sets the drawer flags to what the new role has
    setRole: defineEndpoint({ method: "PATCH", path: "/api/staff/:userUuid/store-access/:storeUuid", scope: "tenant", body: z.object({ role: z.enum(StoreRole) }), response: zDone }),
    setPin: defineEndpoint({ method: "POST", path: "/api/staff/:userUuid/reset-pin", scope: "tenant", body: z.object({ storeUuid: z.uuid(), newPin: s.pin }), response: zDone }),
    // Takes effect at once, at every store of the business
    terminate: defineEndpoint({ method: "POST", path: "/api/staff/:userUuid/terminate", scope: "tenant", body: z.object({ storeUuid: z.uuid(), reason: z.string().max(500).optional() }), response: s.terminated }),
};

export const terminals = {
    list: defineEndpoint({ method: "GET", path: "/api/pos/terminals", scope: "tenant", query: z.object({ storeUuid: z.uuid() }), response: s.terminals }),
    // For good: the same device has to be registered again
    revoke: defineEndpoint({ method: "POST", path: "/api/pos/terminals/:terminalUuid/revoke", scope: "tenant", response: zDone }),
};
