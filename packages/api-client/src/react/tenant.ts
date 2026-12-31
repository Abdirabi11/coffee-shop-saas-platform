// The selected business, in one place: pass `get` to createApiClient as
// getTenantUuid and the whole object to ApiProvider, so what is requested and
// what it is cached under can't name different ones
export function createTenantSelection(initial: string | null = null) {
    let current = initial;
    const listeners = new Set<() => void>();
    return {
        get: () => current,
        set: (tenantUuid: string | null) => {
            if (tenantUuid === current) return;
            current = tenantUuid;
            for (const listener of listeners) listener();
        },
        subscribe: (listener: () => void) => {
            listeners.add(listener);
            return () => void listeners.delete(listener);
        },
    };
}
export type TenantSelection = ReturnType<typeof createTenantSelection>;
