import { useApi, useRealtime, useRealtimeStatus, useTenantUuid } from "@coffee-shop/api-client/react";
import { rooms } from "@coffee-shop/api-client/realtime";
import { Link, Navigate, NavLink, Outlet, useMatch, useNavigate } from "react-router";
import { Menu, MenuItem } from "@/components/menu";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { canManageStore, findMembership, isBusinessAdmin, isTenantWide, officeStores } from "./access";
import { useAccount, useAdmin, useReadOnly } from "./session";
import { useViewedMembership } from "./viewing";

export function useMembership() {
    const own = findMembership(useAccount(), useTenantUuid());
    return useViewedMembership() ?? own;
}

export function useSwitchTenant() {
    const navigate = useNavigate();
    const { switchTenant } = useAdmin();
    return (tenantUuid: string) => void switchTenant(tenantUuid, () => navigate("/", { replace: true }));
}

export function useSignOut() {
    const { session } = useApi();
    const { leave } = useAdmin();
    return () => void leave(session.signOut);
}

// For pages outside the shell
export function SignedInFooter() {
    const { email, phoneNumber } = useAccount();
    const signOut = useSignOut();
    return (
        <footer className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t pt-4 text-sm">
            <span className="text-muted-foreground">{email ?? phoneNumber}</span>
            <Link to="/account/password" className="underline">Your account</Link>
            <Button variant="link" onClick={signOut}>Sign out</Button>
        </footer>
    );
}

export function BusinessList() {
    const { memberships } = useAccount();
    const switchTenant = useSwitchTenant();
    return (
        <ul className="grid gap-2">
            {memberships.map(({ uuid, tenant }) => (
                <li key={uuid}>
                    <Button variant="outline" className="w-full" onClick={() => switchTenant(tenant.uuid)}>
                        {tenant.name}{tenant.status !== "ACTIVE" && " (suspended)"}
                    </Button>
                </li>
            ))}
        </ul>
    );
}

function Suspended({ name }: { name: string }) {
    const { memberships } = useAccount();
    return (
        <Page title={`${name} is suspended`}>
            <p>Nobody can work in this business for now. Its owner can contact support.</p>
            {memberships.length > 1 && <><h2 className="font-medium">Your businesses</h2><BusinessList /></>}
            <SignedInFooter />
        </Page>
    );
}

// Quiet while it connects: only a page that was live can fall behind
function LiveStatus() {
    const status = useRealtimeStatus();
    return (
        <span role="status" className="text-sm text-muted-foreground">
            {status === "reconnecting" && "Reconnecting to live updates…"}
            {(status === "offline" || status === "unauthorized") && "Live updates are off."}
        </span>
    );
}

// A component of its own, so that it lives only while the shell is on screen
function Live({ tenantUuid, storeUuid }: { tenantUuid: string | null; storeUuid: string | undefined }) {
    useRealtime(tenantUuid && rooms.tenant(tenantUuid));
    useRealtime(storeUuid ? rooms.store(storeUuid) : null);
    return tenantUuid || storeUuid ? <LiveStatus /> : null;
}

export function AccountMenu() {
    const { firstName, email, phoneNumber } = useAccount();
    const navigate = useNavigate();
    const signOut = useSignOut();
    return (
        <Menu label="Your account" trigger={firstName || email || phoneNumber}>
            {ACCOUNT_PAGES.map(({ path, name }) => <MenuItem key={path} onSelect={() => void navigate(path)}>{name}</MenuItem>)}
            <MenuItem onSelect={signOut}>Sign out</MenuItem>
            <MenuItem onSelect={() => void navigate("/account/sign-out-everywhere")}>Sign out everywhere…</MenuItem>
        </Menu>
    );
}

export const navLink = "rounded-md px-3 py-2 text-sm hover:bg-muted aria-[current=page]:bg-muted aria-[current=page]:font-semibold";

// Everything about one business
export function Shell() {
    const account = useAccount();
    const membership = useMembership();
    const readOnly = useReadOnly();
    const navigate = useNavigate();
    const switchTenant = useSwitchTenant();
    const storeUuid = useMatch("/s/:storeUuid/*")?.params.storeUuid;
    if (!membership) return <Navigate to="/" replace />;
    const { tenant } = membership;
    if (tenant.status !== "ACTIVE" && !readOnly) return <Suspended name={tenant.name} />;

    const tenantWide = isTenantWide(membership);
    const stores = officeStores(membership);
    const store = stores.find(({ uuid }) => uuid === storeUuid);
    return (
        <div className="min-h-dvh">
            <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:bg-card focus:p-3">Skip to content</a>
            <header className="flex flex-wrap items-center gap-2 border-b bg-card p-3">
                {account.memberships.length > 1 && !readOnly
                    ? (
                        <Menu label={`Business: ${tenant.name}`} trigger={tenant.name}>
                            {account.memberships.map(({ uuid, tenant: other }) => (
                                <MenuItem key={uuid} current={other.uuid === tenant.uuid} onSelect={() => { if (other.uuid !== tenant.uuid) switchTenant(other.uuid); }}>
                                    {other.name}
                                </MenuItem>
                            ))}
                        </Menu>
                    )
                    : <strong className="px-2">{tenant.name}</strong>}
                {(tenantWide || stores.length > 1) && (
                    <Menu label={`Store: ${store?.name ?? "All stores"}`} trigger={store?.name ?? "All stores"}>
                        {tenantWide && <MenuItem current={!store} onSelect={() => void navigate("/overview")}>All stores</MenuItem>}
                        {stores.map(({ uuid, name }) => (
                            <MenuItem key={uuid} current={uuid === storeUuid} onSelect={() => void navigate(`/s/${uuid}`)}>{name}</MenuItem>
                        ))}
                    </Menu>
                )}
                <Live tenantUuid={tenantWide ? tenant.uuid : null} storeUuid={store?.uuid} />
                <div className="ml-auto"><AccountMenu /></div>
            </header>
            <div className="md:flex">
                {/* Later prompts add their pages here, under the same two conditions */}
                <nav aria-label="Main" className="flex flex-wrap gap-1 p-3 md:w-52 md:shrink-0 md:flex-col md:flex-nowrap">
                    {tenantWide && <NavLink to="/overview" className={navLink}>Overview</NavLink>}
                    {isBusinessAdmin(membership) && <NavLink to="/staff" className={navLink}>All staff</NavLink>}
                    {store && <NavLink to={`/s/${store.uuid}`} end className={navLink}>{store.name}</NavLink>}
                    {store && <NavLink to={`/s/${store.uuid}/orders`} end className={navLink}>Live orders</NavLink>}
                    {store && canManageStore(membership, store.uuid) && (
                        <>
                            <NavLink to={`/s/${store.uuid}/all-orders`} className={navLink}>All orders</NavLink>
                            <NavLink to={`/s/${store.uuid}/refunds`} className={navLink}>Refunds</NavLink>
                            <NavLink to={`/s/${store.uuid}/drawers`} className={navLink}>Drawers</NavLink>
                            <NavLink to={`/s/${store.uuid}/daily-close`} className={navLink}>Daily close</NavLink>
                            <NavLink to={`/s/${store.uuid}/menu`} className={navLink}>Menu</NavLink>
                        </>
                    )}
                    {store && <NavLink to={`/s/${store.uuid}/staff`} className={navLink}>Staff</NavLink>}
                    {store && <NavLink to={`/s/${store.uuid}/shifts`} className={navLink}>Shifts</NavLink>}
                    {store && <NavLink to={`/s/${store.uuid}/approvals`} className={navLink}>Approvals</NavLink>}
                    {store && canManageStore(membership, store.uuid) && <NavLink to={`/s/${store.uuid}/tills`} className={navLink}>Tills</NavLink>}
                </nav>
                <main id="content" tabIndex={-1} className="min-w-0 flex-1 p-6 outline-none"><Outlet /></main>
            </div>
        </div>
    );
}

export const ACCOUNT_PAGES = [
    { path: "/account/password", name: "Password" },
    { path: "/account/two-factor", name: "Two-factor sign-in" },
    { path: "/account/sessions", name: "Sessions" },
    { path: "/account/devices", name: "Devices" },
];
