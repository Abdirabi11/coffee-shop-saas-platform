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
};

export const terminals = {
    list: defineEndpoint({ method: "GET", path: "/api/pos/terminals", scope: "tenant", query: z.object({ storeUuid: z.uuid() }), response: s.terminals }),
};
