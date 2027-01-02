import { createContext, createElement, type ReactNode, useContext, useMemo, useSyncExternalStore } from "react";
import { type QueryKey, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createSessionApi } from "../endpoints/session.ts";
import type { ApiClient } from "../http/client.ts";
import { TenantRequiredError } from "../http/errors.ts";
import { type TenantKeys, tenantKeys } from "./keys.ts";
import type { Realtime } from "../realtime/realtime.ts";
import type { TenantSelection } from "./tenant.ts";

type Api = { client: ApiClient; session: ReturnType<typeof createSessionApi>; tenant: TenantSelection; realtime?: Realtime };
const ApiContext = createContext<Api | null>(null);

// Inside a QueryClientProvider
export function ApiProvider({ client, tenant, realtime, children }: { client: ApiClient; tenant: TenantSelection; realtime?: Realtime; children?: ReactNode }) {
    const api = useMemo(() => ({ client, tenant, realtime, session: createSessionApi(client) }), [client, tenant, realtime]);
    return createElement(ApiContext.Provider, { value: api }, children);
}

export function useApi(): Api {
    const api = useContext(ApiContext);
    if (!api) throw new Error("useApi needs an ApiProvider above it");
    return api;
}

export function useTenantUuid(): string | null {
    const { tenant } = useApi();
    return useSyncExternalStore(tenant.subscribe, tenant.get, tenant.get);
}

export type Fetcher<T> = (client: ApiClient, signal: AbortSignal) => Promise<T>;

// Something of the signed-in person's. The client already retries reads.
export function useMyQuery<T>(queryKey: QueryKey, read: Fetcher<T>, { refetchInterval }: { refetchInterval?: number } = {}) {
    const { client } = useApi();
    return useQuery({ queryKey, queryFn: ({ signal }) => read(client, signal), retry: false, refetchInterval });
}

// Something of the selected business's; waits while there is none
export function useTenantQuery<T>(key: (keys: TenantKeys) => QueryKey, read: Fetcher<T>, { enabled = true, refetchInterval }: { enabled?: boolean; refetchInterval?: number | false } = {}) {
    const { client, tenant } = useApi();
    const tenantUuid = useTenantUuid();
    return useQuery({
        queryKey: key(tenantKeys(tenantUuid ?? "")),
        queryFn: ({ signal }) => {
            // A refetch started just after a switch would store the new
            // business's data under the old one's key
            if (tenant.get() !== tenantUuid) throw new TenantRequiredError("This query");
            return read(client, signal);
        },
        enabled: enabled && tenantUuid !== null,
        refetchInterval,
        retry: false,
    });
}

export function useMyMutation<V, T>(run: (client: ApiClient, variables: V) => Promise<T>, ...stale: QueryKey[]) {
    const { client } = useApi();
    const queries = useQueryClient();
    return useMutation({
        mutationFn: (variables: V) => run(client, variables),
        onSuccess: () => Promise.all(stale.map((queryKey) => queries.invalidateQueries({ queryKey }))),
    });
}

// For what must not outlive the request, like a PIN: a mutation keeps what it
// was given in the cache for as long as its component is there
export function useUncachedTenantAction<V, T>(run: (client: ApiClient, variables: V) => Promise<T>, stale: (keys: TenantKeys) => QueryKey) {
    const { client } = useApi();
    const queries = useQueryClient();
    const queryKey = stale(tenantKeys(useTenantUuid() ?? ""));
    return async (variables: V) => {
        const result = await run(client, variables);
        await queries.invalidateQueries({ queryKey });
        return result;
    };
}

export function useTenantMutation<V, T>(run: (client: ApiClient, variables: V) => Promise<T>, stale: (keys: TenantKeys) => QueryKey, ...alsoStale: QueryKey[]) {
    return useMyMutation(run, stale(tenantKeys(useTenantUuid() ?? "")), ...alsoStale);
}
