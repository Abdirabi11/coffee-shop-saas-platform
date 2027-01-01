import { z } from "zod";
import { inside, zMinor } from "./common.ts";

// The limits the server enforces on what a business has
export const PLAN_LIMITS = ["maxStores", "maxStaff", "maxProducts"] as const;
export type PlanLimit = (typeof PLAN_LIMITS)[number];
const isPlanLimit = (key: string): key is PlanLimit => (PLAN_LIMITS as readonly string[]).includes(key);

const plan = z.object({
    uuid: z.string(),
    name: z.string(),
    tagline: z.string().nullable(),
    description: z.string().nullable(),
    prices: z.array(z.object({ interval: z.string(), intervalCount: z.int(), amount: zMinor, currency: z.string(), isDefault: z.boolean() })),
    quotas: z.array(z.object({ quotaKey: z.string(), limit: z.int(), limitType: z.string() })),
}).transform(({ prices, quotas, ...rest }) => {
    // The one a monthly subscription is made with
    const monthly = prices.filter(({ interval, intervalCount }) => interval === "MONTHLY" && intervalCount === 1);
    const limits: Partial<Record<PlanLimit, number>> = {};
    for (const { quotaKey, limit, limitType } of quotas) if (limitType === "HARD" && isPlanLimit(quotaKey)) limits[quotaKey] = limit;
    const price = monthly.find(({ isDefault }) => isDefault) ?? monthly[0];
    return { ...rest, monthly: price ? { amount: price.amount, currency: price.currency } : null, limits };
});
export type Plan = z.output<typeof plan>;
export const plans = inside("plans", z.array(plan));

export const createSubscriptionBody = z.object({ planUuid: z.string().min(1), interval: z.literal("MONTHLY") });
// Only ever one that is in force: otherwise the answer is 404 NO_SUBSCRIPTION
export const subscription = inside("subscription", z.object({ uuid: z.string(), planUuid: z.string(), status: z.string() }));
