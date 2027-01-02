import { z } from "zod";
import { PLAN_LIMITS } from "./billing.ts";
import { inside, zMinor } from "./common.ts";

// For super admins. Two kinds of money meet here: what customers paid the
// businesses for orders, and what businesses pay the platform for their plan.

export const platformOverview = inside("data", z.object({
    tenants: z.object({ total: z.int(), active: z.int(), suspended: z.int() }),
    subscriptions: z.object({ active: z.int(), trialing: z.int(), cancelled: z.int() }),
    // Order money. Payments with status COMPLETED only: paid at a till and not
    // refunded since. Online ones stay PAID, so they aren't in it.
    revenue: z.object({ total: zMinor, period: zMinor }),
    orders: z.object({ total: z.int(), period: z.int() }), // completed ones
    stores: z.object({ total: z.int(), active: z.int() }),
    users: z.object({ total: z.int() }),
}));

export const platformHealth = inside("data", z.object({
    activity: z.object({ orders24h: z.int(), payments24h: z.int(), signups24h: z.int() }),
    issues: z.object({ failedPayments24h: z.int() }),
}));

export const platformRevenue = inside("data", z.object({
    byMethod: z.array(z.object({ method: z.string().nullable(), revenue: zMinor, count: z.int() })), // order money, as above
    invoices: z.object({ revenue: zMinor, count: z.int() }), // plan money: invoices marked as paid
}));

export const platformGrowth = inside("data", z.object({ tenants: z.object({ current: z.int() }) }));
export const platformRisk = inside("data", z.object({ payments: z.object({ failed7d: z.int() }) }));
export const platformTenantHealth = inside("data", z.object({ pastDue: z.int(), trialing: z.int() }));
export const platformAlerts = inside("data", z.object({
    alerts: z.array(z.object({ uuid: z.string(), level: z.string(), title: z.string(), message: z.string(), createdAt: z.string() })),
}));
export const webhookStatistics = inside("statistics", z.object({ dlqCount: z.int() }));

const pagination = z.object({ total: z.int(), limit: z.int(), offset: z.int(), hasMore: z.boolean() });
const person = z.object({ uuid: z.string(), firstName: z.string(), lastName: z.string(), email: z.string().nullable(), phoneNumber: z.string() });
const planRef = z.object({ uuid: z.string(), name: z.string(), tier: z.string() });

const platformTenantRow = z.object({
    uuid: z.string(), name: z.string(), slug: z.string(), email: z.string(),
    status: z.string(), // only ACTIVE ones can be worked in
    createdAt: z.string(),
    suspendedAt: z.string().nullable(), suspendedReason: z.string().nullable(),
    owner: person,
    subscription: z.object({ status: z.string(), plan: planRef }).nullable(),
    storesCount: z.int(),
});
export const platformTenants = inside("data", z.object({ tenants: z.array(platformTenantRow), pagination }));
export type PlatformTenantRow = z.output<typeof platformTenantRow>;

export const platformTenant = inside("data", platformTenantRow.extend({
    phone: z.string().nullable(),
    stores: z.array(z.object({ uuid: z.string(), name: z.string(), city: z.string(), timezone: z.string(), status: z.string() })),
    subscription: z.object({
        status: z.string(), plan: planRef, planVersion: z.int(), interval: z.string(), currency: z.string(), currentPeriodAmount: zMinor,
        currentPeriodEnd: z.string(), trialEnd: z.string().nullable(),
    }).nullable(),
    usage: z.array(z.object({ key: z.string(), used: z.int(), limit: z.int().nullable() })), // null: the plan sets none
}));
export type PlatformTenant = z.output<typeof platformTenant>;

const platformUser = person.extend({
    globalRole: z.string(), createdAt: z.string(), lastLoginAt: z.string().nullable(),
    isBanned: z.boolean(), bannedAt: z.string().nullable(), banReason: z.string().nullable(),
    memberships: z.array(z.object({ role: z.string(), tenant: z.object({ uuid: z.string(), name: z.string() }) })),
});
export const platformUsers = inside("data", z.object({ users: z.array(platformUser), pagination }));
export type PlatformUser = z.output<typeof platformUser>;

// For suspending a business and for banning a person
export const reasonBody = z.object({ reason: z.string().trim().min(3, "Say why, in a few words").max(500, "Use at most 500 characters") });

// Every plan, disabled ones too. Subscribers are those in force.
const platformPlan = planRef.extend({
    description: z.string().nullable(), isActive: z.boolean(), isPublic: z.boolean(), trialDays: z.int(), subscribers: z.int(),
    prices: z.array(z.object({ uuid: z.string(), interval: z.string(), intervalCount: z.int(), amount: zMinor, currency: z.string(), isActive: z.boolean() })),
    quotas: z.array(z.object({ quotaKey: z.string(), limit: z.int(), limitType: z.string(), enforced: z.boolean() })),
    versions: z.array(z.object({ uuid: z.string(), version: z.int(), isActive: z.boolean(), changeDescription: z.string().nullable(), features: z.unknown(), createdAt: z.string() })), // latest first
});
export const platformPlans = inside("data", z.array(platformPlan));
export type PlatformPlan = z.output<typeof platformPlan>;

// The server knows more tiers, but makes plans of these only
export const PLAN_TIERS = ["FREE", "STARTER", "PROFESSIONAL", "ENTERPRISE"] as const;
export const PRICE_INTERVALS = ["MONTHLY", "QUARTERLY", "YEARLY"] as const;
export const createPlanBody = z.object({
    name: z.string().trim().min(3, "Use at least 3 characters").max(100, "Use at most 100 characters"),
    description: z.string().trim().max(500, "Use at most 500 characters").optional(),
    tier: z.enum(PLAN_TIERS),
    trialDays: z.int().min(1).max(90), // 0 would be made 14
});
export const planCreated = inside("plan", z.object({ uuid: z.string() }));
export const addPriceBody = z.object({ interval: z.enum(PRICE_INTERVALS), amount: zMinor.positive(), currency: z.literal("USD") });
const limit = z.int().positive().max(2_147_483_647);
export const addQuotaBody = z.object({ quotaKey: z.enum(PLAN_LIMITS), quotaName: z.string(), limit });
export const setQuotaBody = z.object({ limit });
// The server takes anything here, so this is what keeps it right
export const createVersionBody = z.object({ priceMonthly: zMinor.nonnegative(), features: z.unknown(), quotas: z.partialRecord(z.enum(PLAN_LIMITS), limit), changeDescription: z.string().trim().min(3, "Say what changed, in a few words").max(500, "Use at most 500 characters") });

// What a provider sent and couldn't be processed. The notice itself is left
// out: it has customers' details in it.
const failedWebhook = z.object({
    uuid: z.string(), provider: z.string(), eventUuid: z.string(), eventType: z.string(), errorMessage: z.string(), attemptCount: z.int(), status: z.string(), createdAt: z.string(),
});
export const failedWebhooks = z.object({ data: z.array(failedWebhook), meta: z.object({ page: z.int(), limit: z.int(), total: z.int(), pages: z.int() }) });
export type FailedWebhook = z.output<typeof failedWebhook>;
export const WEBHOOK_STATUSES = ["FAILED", "RETRYING", "RESOLVED", "ABANDONED"] as const;

export const maintenance = inside("data", z.object({ enabled: z.boolean(), message: z.string().nullable() }));
export const setMaintenanceBody = z.object({
    enabled: z.boolean(),
    message: z.string().trim().max(500).nullish(), // null: the server's own words
    reason: z.string().trim().max(500).optional(), // kept in the history, never shown
});
