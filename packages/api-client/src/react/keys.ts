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
        invitations: [...all, "invitations"] as const,
        staffProfile: (userUuid: string) => [...all, "staff", userUuid] as const,
    };
};
export type TenantKeys = ReturnType<typeof tenantKeys>;
