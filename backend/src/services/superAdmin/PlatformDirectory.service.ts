import type { Prisma, TenantStatus } from "@prisma/client";
import prisma from "../../config/prisma.ts";
import { AppError } from "../../utils/AppError.ts";
import { ACTIVE_SUBSCRIPTION_STATUSES, LIMIT_KEYS, PlanLimitService } from "../billing/PlanLimit.service.ts";

type Page = { search?: string; limit: number; offset: number };

// Every word has to match somewhere, so "amina yusuf" finds a full name
const words = (search = "") => search.split(/\s+/).filter(Boolean);
const like = (word: string) => ({ contains: word, mode: "insensitive" as const });

const pageOf = ({ limit, offset }: Page, total: number) => ({ total, limit, offset, hasMore: offset + limit < total });

const person = { uuid: true, firstName: true, lastName: true, email: true, phoneNumber: true } as const;

const tenantRow = {
    uuid: true, name: true, slug: true, email: true, status: true,
    createdAt: true, suspendedAt: true, suspendedReason: true,
    owner: { select: person },
    subscription: { select: { status: true, plan: { select: { uuid: true, name: true, tier: true } } } },
    _count: { select: { stores: { where: { deletedAt: null } } } },
} satisfies Prisma.TenantSelect;

function toTenantRow({ _count, ...tenant }: Prisma.TenantGetPayload<{ select: typeof tenantRow }>) {
    return { ...tenant, storesCount: _count.stores };
}

// Looking up tenants and users across the platform, for super admins. Not
// cached: a suspension or a ban shows on the next read.
export class PlatformDirectoryService {
    static async listTenants(input: Page & { status?: TenantStatus }) {
        const where: Prisma.TenantWhereInput = {
            ...(input.status && { status: input.status }),
            AND: words(input.search).map((word) => ({
                OR: [{ name: like(word) }, { slug: like(word) }, { email: like(word) }, { owner: { email: like(word) } }, { owner: { phoneNumber: like(word) } }],
            })),
        };
        const [tenants, total] = await Promise.all([
            prisma.tenant.findMany({
                where, select: tenantRow, take: input.limit, skip: input.offset,
                // uuid too: rows created together must not move between pages
                orderBy: [{ createdAt: "desc" }, { uuid: "asc" }],
            }),
            prisma.tenant.count({ where }),
        ]);
        return { tenants: tenants.map(toTenantRow), pagination: pageOf(input, total) };
    }

    static async getTenant(tenantUuid: string) {
        const tenant = await prisma.tenant.findUnique({
            where: { uuid: tenantUuid },
            select: {
                ...tenantRow,
                phone: true,
                stores: {
                    where: { deletedAt: null },
                    select: { uuid: true, name: true, city: true, timezone: true, status: true },
                    orderBy: { name: "asc" },
                },
                subscription: {
                    select: {
                        status: true, interval: true, currency: true, currentPeriodAmount: true,
                        currentPeriodStart: true, currentPeriodEnd: true, trialEnd: true,
                        plan: { select: { uuid: true, name: true, tier: true, quotas: { where: { enforced: true } } } },
                        planVersion: { select: { version: true, quotas: true } },
                    },
                },
            },
        });
        if (!tenant) throw new AppError(404, "TENANT_NOT_FOUND", "Tenant not found");

        // The limits as they apply when something is added (PlanLimitService.lockPlan)
        const { subscription } = tenant;
        const limits = subscription && ACTIVE_SUBSCRIPTION_STATUSES.has(subscription.status)
            ? PlanLimitService.limitsFor(subscription.plan.quotas, subscription.planVersion.quotas)
            : {};
        const usage = await Promise.all(LIMIT_KEYS.map(async (key) => ({
            key,
            used: await PlanLimitService.usage(prisma, tenantUuid, key),
            limit: limits[key] ?? null,
        })));

        const { _count, ...rest } = tenant;
        return {
            ...rest,
            storesCount: _count.stores,
            subscription: subscription && {
                ...subscription,
                plan: { uuid: subscription.plan.uuid, name: subscription.plan.name, tier: subscription.plan.tier },
                planVersion: subscription.planVersion.version,
            },
            usage,
        };
    }

    static async listUsers(input: Page & { banned?: boolean }) {
        const isBanned: Prisma.UserWhereInput = { OR: [{ isBanned: true }, { isGloballyBanned: true }] };
        const where: Prisma.UserWhereInput = {
            AND: [
                ...(input.banned === undefined ? [] : [input.banned ? isBanned : { NOT: isBanned }]),
                ...words(input.search).map((word) => ({
                    OR: [{ firstName: like(word) }, { lastName: like(word) }, { email: like(word) }, { phoneNumber: like(word) }],
                })),
            ],
        };
        const [users, total] = await Promise.all([
            prisma.user.findMany({
                where, take: input.limit, skip: input.offset,
                orderBy: [{ createdAt: "desc" }, { uuid: "asc" }],
                select: {
                    ...person,
                    globalRole: true, createdAt: true, lastLoginAt: true,
                    isBanned: true, isGloballyBanned: true, bannedAt: true, banReason: true,
                    tenantUsers: {
                        where: { isActive: true },
                        select: { role: true, tenant: { select: { uuid: true, name: true } } },
                        orderBy: { createdAt: "asc" },
                    },
                },
            }),
            prisma.user.count({ where }),
        ]);
        return {
            // Either flag keeps them out, and unbanning clears both
            users: users.map(({ isGloballyBanned, tenantUsers, ...user }) => ({
                ...user, isBanned: user.isBanned || isGloballyBanned, memberships: tenantUsers,
            })),
            pagination: pageOf(input, total),
        };
    }
}
