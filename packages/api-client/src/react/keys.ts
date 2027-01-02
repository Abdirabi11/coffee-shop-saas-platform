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
        orders: (storeUuid: string) => [...all, "stores", storeUuid, "orders"] as const, // also everything below
        orderBoard: (storeUuid: string) => [...all, "stores", storeUuid, "orders", "board"] as const,
        orderList: (storeUuid: string, filters: object) => [...all, "stores", storeUuid, "orders", "list", filters] as const,
        orderDetail: (storeUuid: string, orderUuid: string) => [...all, "stores", storeUuid, "orders", "detail", orderUuid] as const,
        receipt: (storeUuid: string, paymentUuid: string) => [...all, "stores", storeUuid, "orders", "receipt", paymentUuid] as const,
        refunds: (storeUuid: string, filters: object) => [...all, "stores", storeUuid, "orders", "refunds", filters] as const,
        openDrawers: (storeUuid: string) => [...all, "stores", storeUuid, "orders", "open-drawers"] as const,
        dashboard: (storeUuid: string, ...part: unknown[]) => [...all, "stores", storeUuid, "dashboard", ...part] as const,
        closing: (storeUuid: string, ...part: unknown[]) => [...all, "stores", storeUuid, "closing", ...part] as const,
        tenantDashboard: (...part: unknown[]) => [...all, "dashboard", ...part] as const,
        terminals: (storeUuid: string) => [...all, "stores", storeUuid, "terminals"] as const,
        shifts: (storeUuid: string) => [...all, "stores", storeUuid, "shifts"] as const, // also everything below
        shiftDays: (storeUuid: string, dates: string[]) => [...all, "stores", storeUuid, "shifts", "days", dates] as const,
        shiftCoverage: (storeUuid: string, dates: string[]) => [...all, "stores", storeUuid, "shifts", "coverage", dates] as const,
        approvals: (storeUuid: string) => [...all, "stores", storeUuid, "approvals"] as const,
        subscription: [...all, "subscription"] as const,
        invitations: [...all, "invitations"] as const,
        staff: [...all, "staff"] as const, // also everything below
        members: [...all, "staff", "members"] as const,
        staffList: (storeUuids: string[], includeInactive: boolean) => [...all, "staff", "list", storeUuids, includeInactive] as const,
        staffProfile: (userUuid: string) => [...all, "staff", "person", userUuid] as const,
    };
};
// For super admins. Not under "me": entering a business may drop it.
export const platformKeys = {
    all: ["platform"] as const,
    part: (...part: unknown[]) => ["platform", ...part] as const,
    maintenance: ["platform", "maintenance"] as const,
};
// The same for everyone
export const publicKeys = { plans: ["public", "plans"] as const };
export type TenantKeys = ReturnType<typeof tenantKeys>;
