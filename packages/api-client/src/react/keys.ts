// Query keys. Whatever belongs to a business starts with ["t", tenantUuid], so
// switching drops it all at once. What belongs to the person starts with "me".
export const myKeys = {
    all: ["me"] as const,
    account: ["me", "account"] as const,
    sessions: ["me", "sessions"] as const,
    devices: ["me", "devices"] as const,
};

export const tenantKeys = (tenantUuid: string) => {
    const all = ["t", tenantUuid] as const;
    return {
        all,
        stores: [...all, "stores"] as const, // also everything below
        storeList: [...all, "stores", "list"] as const,
        store: (storeUuid: string) => [...all, "stores", storeUuid] as const,
        storeDetail: (storeUuid: string) => [...all, "stores", storeUuid, "detail"] as const,
        storeHours: (storeUuid: string) => [...all, "stores", storeUuid, "hours"] as const,
        storeExceptions: (storeUuid: string) => [...all, "stores", storeUuid, "exceptions"] as const,
        pricingConfirmed: (storeUuid: string) => [...all, "stores", storeUuid, "pricing-confirmed"] as const,
        menu: (storeUuid: string) => [...all, "stores", storeUuid, "menu"] as const, // also everything below
        categories: (storeUuid: string) => [...all, "stores", storeUuid, "menu", "categories"] as const,
        optionGroups: (storeUuid: string) => [...all, "stores", storeUuid, "menu", "option-groups"] as const,
        terminals: (storeUuid: string) => [...all, "stores", storeUuid, "terminals"] as const,
        subscription: [...all, "subscription"] as const,
        members: [...all, "members"] as const,
        invitations: [...all, "invitations"] as const,
        staffProfile: (userUuid: string) => [...all, "staff", userUuid] as const,
    };
};
// The same for everyone
export const publicKeys = { plans: ["public", "plans"] as const };
export type TenantKeys = ReturnType<typeof tenantKeys>;
