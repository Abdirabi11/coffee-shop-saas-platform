// What the wizard asks, in order, and where someone is in it. Worked out from
// what the server has, so it is the same after a reload and on another device.
export const STEPS = [
    { id: "business", name: "Business" },
    { id: "plan", name: "Plan" },
    { id: "store", name: "Store" },
    { id: "hours", name: "Hours" },
    { id: "tax", name: "Tax" },
    { id: "items", name: "First items" },
    { id: "done", name: "Done" },
] as const;
export type Step = (typeof STEPS)[number]["id"];

export type Facts = {
    hasBusiness: boolean;
    hasPlan: boolean;
    hasStore: boolean;
    hasHours: boolean; // open on at least one day
    pricingConfirmed: boolean;
    hasProduct: boolean;
    sampleUnfinished: boolean; // the sample menu was started and isn't all there
};

// Put off for now. Kept in the page only: once a later step is done, that
// says on its own that the earlier one was passed by.
export type Skipped = { hours?: boolean; sample?: boolean };

export function currentStep(facts: Facts, skipped: Skipped = {}): Step {
    if (!facts.hasBusiness) return "business";
    if (facts.hasProduct) return facts.sampleUnfinished && !skipped.sample ? "items" : "done";
    if (!facts.hasPlan) return "plan";
    if (!facts.hasStore) return "store";
    if (!facts.hasHours && !facts.pricingConfirmed && !skipped.hours) return "hours";
    if (!facts.pricingConfirmed) return "tax";
    return "items";
}

// Steps that can be gone back to, from the address (?step=hours)
const REOPENABLE: readonly Step[] = ["hours", "tax", "items"];
export const reopened = (asked: string | null, { hasStore }: Facts): Step | undefined =>
    hasStore ? REOPENABLE.find((step) => step === asked) : undefined;
