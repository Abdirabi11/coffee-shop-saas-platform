import { createContext, type ReactNode, useContext, useEffect, useSyncExternalStore } from "react";
import { ApiProvider, useMe, useTenantUuid } from "@coffee-shop/api-client/react";
import { QueryClientProvider } from "@tanstack/react-query";
import { Navigate, Outlet, useLocation, useSearchParams } from "react-router";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { loginPath, safeReturnTo } from "@/lib/return-to";
import { readStored } from "@/lib/storage";
import { pickTenant } from "./access";
import type { AdminApi } from "./admin-api";

const AdminContext = createContext<AdminApi | null>(null);

export function AdminProvider({ api, children }: { api: AdminApi; children: ReactNode }) {
    return (
        <AdminContext value={api}>
            <QueryClientProvider client={api.queries}>
                <ApiProvider client={api.client} tenant={api.tenant} realtime={api.realtime}>{children}</ApiProvider>
            </QueryClientProvider>
        </AdminContext>
    );
}

export function useAdmin(): AdminApi {
    const api = useContext(AdminContext);
    if (!api) throw new Error("useAdmin needs an AdminProvider above it");
    return api;
}

export const useSessionStatus = () => {
    const { status } = useAdmin();
    return useSyncExternalStore(status.subscribe, status.get);
};

// The business being viewed by a super admin, if any
export const useViewedTenant = () => {
    const { view } = useAdmin();
    return useSyncExternalStore(view.subscribe, view.get);
};
// Whether to leave out everything that changes something
export const useReadOnly = () => useViewedTenant() !== null;

const Splash = () => (
    <div role="status" className="grid min-h-dvh place-items-center text-muted-foreground">Loading…</div>
);

function Unreachable({ error, retry }: { error?: unknown; retry: () => void }) {
    return (
        <Page title="Can't load your account">
            {error ? <FormError error={error} /> : <p>Can't reach the server. Check your connection and try again.</p>}
            <Button onClick={retry}>Try again</Button>
        </Page>
    );
}

// Neither kind of page is shown until it is known which one it should be
export function Settled({ children }: { children: (signedIn: boolean) => ReactNode }) {
    const status = useSessionStatus();
    const { start } = useAdmin();
    if (status === "starting") return <Splash />;
    if (status === "unreachable") return <Unreachable retry={() => void start()} />;
    if (status === "superseded") {
        return (
            <Page title="Business changed in another tab">
                <p>This tab was still on the previous business. Reload it to go on with the new one.</p>
                <Button onClick={() => window.location.assign("/")}>Reload</Button>
            </Page>
        );
    }
    return children(status === "signed-in");
}

// Pages for someone who is signed in, with their account loaded
export function SignedInOnly() {
    const location = useLocation();
    const left = useSessionStatus() === "left";
    return (
        <Settled>
            {(signedIn) => signedIn ? <WithAccount><Outlet /></WithAccount> : <Navigate to={left ? "/login" : loginPath(location)} replace />}
        </Settled>
    );
}

export function WithAccount({ children }: { children: ReactNode }) {
    const me = useMe();
    if (me.data) return children;
    return me.error ? <Unreachable error={me.error} retry={() => void me.refetch()} /> : <Splash />;
}

// The signed-in person, below WithAccount
export function useAccount() {
    const { data } = useMe();
    if (!data) throw new Error("useAccount needs WithAccount above it");
    return data;
}

// Selects the business before a page can ask for anything of it. There may be
// none: no membership, or several and none chosen.
export function WithTenant() {
    const account = useAccount();
    const selected = useTenantUuid();
    const { enterTenant } = useAdmin();
    const viewed = useViewedTenant();
    const tenantUuid = viewed ?? pickTenant(account, selected, readStored("cs:last-tenant"));
    useEffect(() => {
        if (tenantUuid !== selected) enterTenant(tenantUuid);
    }, [tenantUuid, selected, enterTenant]);
    return tenantUuid === selected ? <Outlet /> : <Splash />;
}

// Login and the like: someone signed in goes on to where they were going
export function SignedOutOnly() {
    const [query] = useSearchParams();
    return <Settled>{(signedIn) => (signedIn ? <Navigate to={safeReturnTo(query.get("returnTo"))} replace /> : <Outlet />)}</Settled>;
}
