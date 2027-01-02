import type { Request, Response } from "express";
import { AccessRevocationService } from "../../services/staff/AccessRevocation.service.ts";
import { planLimitErrorResponse } from "../../services/billing/PlanLimit.service.ts";
import prisma from "../../config/prisma.ts"
import { TenantInvitationService } from "../../services/tenant/TenantInvitation.service.ts";
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { AppError } from "../../utils/AppError.ts";
import {
    RoleAssignmentError,
    assertCanAssignStoreRole,
    assertCanAssignTenantRole,
    assertCanModifyTenantMember,
    assertStoreInTenant,
    callerTenantRank,
    findTenantMember,
} from "../../domain/auth/roleHierarchy.ts";

const TENANT_ADMIN_RANK = 2;

const roleErrorResponse = (res: Response, error: RoleAssignmentError) =>
    res.status(error.status).json({ success: false, error: error.code });

export class TenantStaffController {
 
    // GET /tenant/staff
    static async listStaff(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
 
            const staff = await prisma.tenantUser.findMany({
                where: { tenantUuid, isActive: true },
                // Pay is for the owner and tenant admins, as in the staff
                // profile, whoever else the route may let in
                omit: { payRate: callerTenantRank(req) < TENANT_ADMIN_RANK },
                include: {
                    user: {
                        select: {
                            uuid: true,
                            name: true,
                            email: true,
                            phoneNumber: true,
                            profilePhoto: true,
                        },
                    },
                },
                orderBy: { createdAt: "desc" },
            });
 
            return res.status(200).json({ success: true, data: staff });
        } catch (error: any) {
            logWithContext("error", "[TenantStaff] List failed", { error: error.message });
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // POST /tenant/staff/invite
    // Body (inviteStaffSchema): { email, role, storeUuids?, storeRole? }
    static async inviteStaff(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
            const { email, role, storeUuids, storeRole } = req.body;

            // Only roles below the caller's own (see roleHierarchy), and only
            // stores of this tenant
            assertCanAssignTenantRole(req, role);
            for (const storeUuid of storeUuids) {
                await assertStoreInTenant(req, storeUuid);
                if (storeRole) await assertCanAssignStoreRole(req, storeUuid, storeRole);
            }
 
            const invitation = await TenantInvitationService.inviteUser({
                tenantUuid,
                email,
                role,
                storeUuids,
                storeRole,
                invitedBy: req.user!.userUuid,
            });
 
            return res.status(201).json({ success: true, data: invitation });
        } catch (error: any) {
            if (error instanceof RoleAssignmentError) return roleErrorResponse(res, error);
            if (error.message === "USER_ALREADY_MEMBER") {
                return res.status(409).json({ success: false, error: "USER_ALREADY_MEMBER" });
            }
            const limited = planLimitErrorResponse(res, error);
            if (limited) return limited;
            logWithContext("error", "[TenantStaff] Invite failed", { error: error.message });
            return res.status(500).json({ success: false, error: "INVITE_FAILED" });
        }
    }
 
    // PATCH /tenant/staff/:staffUuid
    static async updateStaff(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
            const { staffUuid } = req.params;
            const { role, isActive } = req.body;

            // Not yourself, not the owner, not a peer or superior; and only
            // roles below your own
            const target = await findTenantMember(req, { uuid: staffUuid });
            assertCanModifyTenantMember(req, target);
            if (role !== undefined) assertCanAssignTenantRole(req, role);
 
            const updated = await prisma.tenantUser.update({
                where: { uuid: staffUuid, tenantUuid },
                data: { ...(role && { role }), ...(isActive !== undefined && { isActive }) },
            });
 
            logWithContext("info", "[TenantStaff] Updated", { staffUuid, role, isActive });
            return res.status(200).json({ success: true, data: updated });
        } catch (error: any) {
            if (error instanceof RoleAssignmentError) return roleErrorResponse(res, error);
            logWithContext("error", "[TenantStaff] Update failed", { error: error.message });
            return res.status(500).json({ success: false, error: "UPDATE_FAILED" });
        }
    }
 
    // DELETE /tenant/staff/:staffUuid
    static async removeStaff(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
            const { staffUuid } = req.params;
            const actor = req.user!;

            const target = await findTenantMember(req, { uuid: staffUuid });
            assertCanModifyTenantMember(req, target);
 
            // Membership, store access, open time entry and drawer, shifts,
            // tokens and sockets, all at once
            const revoked = await AccessRevocationService.revokeTenantAccess({
                tenantUuid,
                userUuid: target.userUuid,
                revokedBy: actor.userUuid,
                reason: "Removed from the business",
            });

            logWithContext("info", "[TenantStaff] Removed", { staffUuid, by: actor.userUuid });
            return res.status(200).json({ success: true, message: "Staff member removed", revoked });
        } catch (error: any) {
            if (error instanceof RoleAssignmentError) return roleErrorResponse(res, error);
            logWithContext("error", "[TenantStaff] Remove failed", { error: error.message });
            return res.status(500).json({ success: false, error: "REMOVE_FAILED" });
        }
    }
 
    // GET /tenant/staff/invitations
    static async listInvitations(req: Request, res: Response) {
        try {
            const tenantUuid = req.tenant!.uuid;
            const invitations = await TenantInvitationService.listInvitations(tenantUuid);
            return res.status(200).json({ success: true, data: invitations });
        } catch (error: any) {
            return res.status(500).json({ success: false, error: "FETCH_FAILED" });
        }
    }
 
    // DELETE /tenant/staff/invitations/:invitationUuid
    static async revokeInvitation(req: Request, res: Response) {
        try {
            const { invitationUuid } = req.params;
            const user = req.user!;
 
            await TenantInvitationService.revokeInvitation({
                tenantUuid: req.tenant!.uuid,
                invitationUuid,
                revokedBy: user.userUuid,
            });
 
            return res.status(200).json({ success: true, message: "Invitation revoked" });
        } catch (error: any) {
            if (error instanceof AppError) throw error;
            return res.status(500).json({ success: false, error: "REVOKE_FAILED" });
        }
    }
}