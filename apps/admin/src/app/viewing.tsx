import { createContext, type ReactNode, useContext, useEffect, useMemo } from "react";
import type { schemas } from "@coffee-shop/api-client";
import { usePlatformTenant } from "@coffee-shop/api-client/react";
import { Link, Navigate, Outlet, useParams } from "react-router";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useAccount, useAdmin, useViewedTenant } from "./session";

// A super admin looking at a business as its admin sees it, without changing
// anything. It starts at /view-business/:tenantUuid and ends on any page that
// isn't about that business: see LeaveView in routes.tsx.

const Viewed = createContext<schemas.Membership | undefined>(undefined);
// What stands in for a membership, which the super admin needn't have
export const useViewedMembership = () => useContext(Viewed);

export function EnterView({ notFound }: { notFound: ReactNode }) {
    const { tenantUuid = "" } = useParams();
    const allowed = useAccount().globalRole === "SUPER_ADMIN";
    const viewed = useViewedTenant();
    const { view } = useAdmin();
    useEffect(() => {
        if (allowed) view.set(tenantUuid);
    }, [allowed, tenantUuid, view]);
    if (!allowed) return notFound;
    return viewed === tenantUuid ? <Navigate to="/overview" replace /> : null;
}

export function LeaveView() {
    const viewed = useViewedTenant();
    const { leaveView } = useAdmin();
    useEffect(() => {
        if (viewed) leaveView();
    }, [viewed, leaveView]);
    return viewed ? null : <Outlet />;
}

export function WithViewedTenant({ children }: { children: ReactNode }) {
    const viewed = useViewedTenant();
    return viewed ? <View key={viewed} tenantUuid={viewed}>{children}</View> : children;
}

function View({ tenantUuid, children }: { tenantUuid: string; children: ReactNode }) {
    const { data: tenant, error, refetch } = usePlatformTenant(tenantUuid);
    // A business admin, as the server takes a super admin to be
    const membership = useMemo(() => tenant && {
        uuid: "view", role: "TENANT_ADMIN" as const, isOwner: false, tenant,
        stores: tenant.stores.map(({ uuid, name, timezone }) => ({ uuid, name, timezone, role: "ADMIN" as const })),
    }, [tenant]);
    const exit = <Button asChild variant="outline"><Link to={`/platform/businesses/${tenantUuid}`}>Stop viewing</Link></Button>;
    if (!tenant) {
        return (
            <Page title={error ? "Can't open this business" : "Opening the business"}>
                {error ? <><FormError error={error} /><Button onClick={() => void refetch()}>Try again</Button></> : <p role="status">Loading…</p>}
                {exit}
            </Page>
        );
    }
    return (
        <Viewed value={membership}>
            <section aria-label="View only" className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 bg-amber-300 px-4 py-2 text-sm text-black">
                <p><strong>You're viewing {tenant.name}{tenant.status !== "ACTIVE" && ", which is suspended"}.</strong> Nothing can be changed here.</p>
                {exit}
            </section>
            {children}
        </Viewed>
    );
}
