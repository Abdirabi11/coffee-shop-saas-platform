import { useCategories, useOptionGroups, useStoreHours, useStorePricingConfirmed, useSubscription } from "@coffee-shop/api-client/react";
import { useMembership } from "@/app/shell";
import { sampleUnfinished } from "./sample-menu";
import type { Facts } from "./steps";

type Query = { isPending: boolean; error: unknown; data: unknown; refetch: () => unknown };

// What the server has of the business being set up. The wizard is for the
// first store; a second one means this is long past.
export function useOnboardingState() {
    const membership = useMembership();
    const storeUuid = membership?.stores[0]?.uuid;
    const business = { enabled: !!membership };
    const store = { enabled: !!storeUuid };
    const subscription = useSubscription(business);
    const hours = useStoreHours(storeUuid ?? "", store);
    const pricing = useStorePricingConfirmed(storeUuid ?? "", store);
    const categories = useCategories(storeUuid ?? "", store);
    const groups = useOptionGroups(storeUuid ?? "", store);

    const needed: Query[] = [...(membership ? [subscription] : []), ...(storeUuid ? [hours, pricing, categories, groups] : [])];
    const failed = needed.filter(({ error, data }) => error && data === undefined);
    const facts: Facts | undefined = needed.some(({ data }) => data === undefined) ? undefined : {
        hasBusiness: !!membership,
        hasPlan: !!subscription.data,
        hasStore: !!storeUuid,
        hasHours: !!hours.data?.some(({ isClosed }) => !isClosed),
        pricingConfirmed: !!pricing.data,
        hasProduct: !!categories.data?.some(({ products }) => products.length > 0),
        sampleUnfinished: sampleUnfinished(categories.data ?? [], groups.data ?? []),
    };
    return { membership, storeUuid, facts, error: failed[0]?.error, retry: () => failed.forEach(({ refetch }) => void refetch()) };
}
