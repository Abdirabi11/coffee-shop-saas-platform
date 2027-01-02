import { ApiError, AUTH_CHANNEL, createApiClient, type FetchLike, type LocksLike, webAuth } from "@coffee-shop/api-client";
import { createTenantSelection, myKeys } from "@coffee-shop/api-client/react";
import { createRealtime, type Realtime } from "@coffee-shop/api-client/realtime";
import { MutationCache, QueryCache, QueryClient } from "@tanstack/react-query";
import { deviceId, readViewed, store, storeViewed } from "@/lib/storage";

// starting     asking whether the browser's cookie still holds a session, or
//              changing business: nothing of an account is on screen
// unreachable  no answer to that, which says nothing about the session
// left         signed out by their own choice, so the next person to sign in
//              isn't taken to the page they left
// superseded   another tab went on to another business
export type SessionStatus = "starting" | "signed-in" | "signed-out" | "left" | "unreachable" | "superseded";

// Everything that lives as long as the page. The options are for tests.
export function createAdminApi({ fetch, realtime: given }: { fetch?: FetchLike; realtime?: Realtime } = {}) {
    let status: SessionStatus = "starting";
    let leaving = false;
    const listeners = new Set<() => void>();
    const setStatus = (next: SessionStatus) => {
        status = next;
        for (const listener of listeners) listener();
    };

    // The business was suspended, or this person removed from it: load the
    // account again, which says so, and the pages follow from that
    const onError = (error: unknown) => {
        if (error instanceof ApiError && ["TENANT_SUSPENDED", "NO_TENANT_ACCESS"].includes(error.code)) {
            void queries.invalidateQueries({ queryKey: myKeys.account });
        }
    };
    const queries: QueryClient = new QueryClient({
        queryCache: new QueryCache({ onError }),
        mutationCache: new MutationCache({ onError }),
        defaultOptions: { queries: { staleTime: 30_000 } },
    });
    const tenant = createTenantSelection();
    // The business a super admin is only viewing. What the pages hide and what
    // the client refuses to send both follow from this one value.
    const view = createTenantSelection(readViewed());
    view.subscribe(() => storeViewed(view.get()));
    const auth = webAuth({
        locks: navigator.locks as LocksLike | undefined,
        channel: new BroadcastChannel(AUTH_CHANNEL),
        onTenantChanged: (chosen) => {
            if (!tenant.get() || tenant.get() === chosen) return;
            realtime.close();
            setStatus("superseded");
        },
        log: (message) => console.warn(message),
    });
    const client = createApiClient({
        baseUrl: "",
        clientType: "web",
        getDeviceId: deviceId,
        getTenantUuid: tenant.get,
        isReadOnly: () => view.get() !== null,
        auth,
        // Here, in another tab, or refused by the server
        onSignedOut: () => {
            realtime.close();
            queries.clear();
            tenant.set(null);
            view.set(null);
            setStatus(leaving ? "left" : "signed-out");
        },
        onSchemaError: (error) => console.error(error),
        fetch,
    });
    const realtime = given ?? createRealtime({ origin: "", getAccessToken: client.getAccessToken, refresh: client.refresh, log: (message) => console.warn(message) });

    const enterTenant = (tenantUuid: string | null) => {
        queries.removeQueries({ predicate: ({ queryKey }) => queryKey[0] !== myKeys.all[0] });
        tenant.set(tenantUuid);
        if (tenantUuid && !view.get()) store("cs:last-tenant", tenantUuid);
    };

    return {
        client,
        queries,
        tenant,
        view,
        realtime,
        status: {
            get: () => status,
            subscribe: (listener: () => void) => {
                listeners.add(listener);
                return () => void listeners.delete(listener);
            },
        },
        // The access token is in memory only, so a new page has none: get one
        // with the cookie. Being refused ends in onSignedOut.
        async start() {
            setStatus("starting");
            try {
                await client.refresh(null);
                setStatus("signed-in");
            } catch {
                if (status === "starting") setStatus("unreachable");
            }
        },
        // After a login endpoint has answered and the client has the token
        signedIn: () => setStatus("signed-in"),
        // For a sign-out the person asked for
        async leave(signOut: () => Promise<unknown>) {
            leaving = true;
            try {
                await signOut();
            } finally {
                leaving = false;
            }
        },
        // The business this page starts in, when none has been on screen yet
        enterTenant,
        // Writing is possible again only once the business is no longer selected
        leaveView() {
            enterTenant(null);
            view.set(null);
        },
        // Takes the old business off the screen before anything of the new one
        // is asked for
        async switchTenant(tenantUuid: string, goHome: () => unknown) {
            setStatus("starting");
            realtime.close();
            await queries.cancelQueries();
            queries.clear();
            if (status !== "starting") return; // signed out meanwhile
            tenant.set(tenantUuid);
            store("cs:last-tenant", tenantUuid);
            auth.announceTenant(tenantUuid);
            await goHome();
            if (status === "starting") setStatus("signed-in");
        },
    };
}
export type AdminApi = ReturnType<typeof createAdminApi>;
