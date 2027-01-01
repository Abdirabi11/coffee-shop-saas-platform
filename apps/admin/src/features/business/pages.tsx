import { useEffect } from "react";
import { useStore, useTenantUuid } from "@coffee-shop/api-client/react";
import { Link, Navigate, useParams } from "react-router";
import { canReadStore, isTenantWide, officeStores, startPath } from "@/app/access";
import { useAccount } from "@/app/session";
import { BusinessList, SignedInFooter, useMembership } from "@/app/shell";
import { Content, Page } from "@/components/page";
import { NoAccess, QueryView } from "@/components/query-view";
import { readStored, store as remember } from "@/lib/storage";

export function StartPage() {
    return <Navigate to={startPath(useAccount(), useTenantUuid(), readStored("cs:last-store"))} replace />;
}

export const SelectBusinessPage = () => (
    <Page title="Choose a business">
        <BusinessList />
        <SignedInFooter />
    </Page>
);

export const OnboardingPage = () => (
    <Page title="Set up your business">
        {/* The wizard is P3.2 */}
        <p>You don't belong to a business yet. Setting one up here is coming soon. If someone invited you, open the link in their email.</p>
        <SignedInFooter />
    </Page>
);

export function PlatformPage() {
    const { globalRole } = useAccount();
    return (
        <Page title="Platform">
            {/* The console is P3.6 */}
            {globalRole === "SUPER_ADMIN" ? <p>The platform console isn't built yet.</p> : <NoAccess />}
            <SignedInFooter />
        </Page>
    );
}

export const UsePosPage = () => (
    <Page title="Use the POS app">
        <p>Your work is in the POS app on your store's tablet. Ask your manager for your PIN.</p>
        <SignedInFooter />
    </Page>
);

export function OverviewPage() {
    const membership = useMembership();
    if (!membership || !isTenantWide(membership)) return <Content title="Overview"><NoAccess /></Content>;
    const stores = officeStores(membership);
    return (
        <Content title="Overview">
            {stores.length === 0 && <p>There are no stores yet.</p>}
            <ul className="grid gap-2">
                {stores.map(({ uuid, name }) => <li key={uuid}><Link to={`/s/${uuid}`} className="underline">{name}</Link></li>)}
            </ul>
        </Content>
    );
}

export function StorePage() {
    const { storeUuid = "" } = useParams();
    const membership = useMembership();
    const store = membership && officeStores(membership).find(({ uuid }) => uuid === storeUuid);
    useEffect(() => {
        if (store) remember("cs:last-store", store.uuid);
    }, [store]);
    if (!membership || !store) return <Content title="Store"><NoAccess /></Content>;
    // Keyed: another store is another page
    return (
        <Content key={store.uuid} title={store.name}>
            {canReadStore(membership, store.uuid) ? <StoreDetails storeUuid={store.uuid} /> : <p>You're a shift supervisor here.</p>}
        </Content>
    );
}

function StoreDetails({ storeUuid }: { storeUuid: string }) {
    return (
        <QueryView query={useStore(storeUuid)}>
            {({ city, address, timezone, status, isOpen }) => (
                <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
                    <dt className="text-muted-foreground">Now</dt><dd>{status !== "ACTIVE" ? "Closed for business" : isOpen ? "Open" : "Closed"}</dd>
                    <dt className="text-muted-foreground">Address</dt><dd>{[address, city].filter(Boolean).join(", ")}</dd>
                    <dt className="text-muted-foreground">Time zone</dt><dd>{timezone}</dd>
                </dl>
            )}
        </QueryView>
    );
}
