import { useMaintenance } from "@coffee-shop/api-client/react";
import { Link, NavLink, Route, Routes } from "react-router";
import { AccountMenu, navLink } from "@/app/shell";
import { Content } from "@/components/page";
import { MaintenancePage } from "./maintenance-page";
import { OverviewPage } from "./overview-page";
import { PlanPage, PlansPage } from "./plans-pages";
import { TenantPage, TenantsPage } from "./tenants-pages";
import { UsersPage } from "./users-page";
import { WebhooksPage } from "./webhooks-page";

function MaintenanceState() {
    const { data, error } = useMaintenance();
    if (!data) return error ? <span role="status" className="text-sm text-destructive">Can't tell whether maintenance is on.</span> : null;
    // An old answer may be wrong by now
    const unsure = error ? " when last checked" : "";
    return (
        <Link to="/platform/maintenance" role="status" className={data.enabled ? "rounded-md bg-destructive px-3 py-1 text-sm font-semibold text-white" : "text-sm text-muted-foreground underline"}>
            {data.enabled ? `Maintenance is on${unsure}: businesses can't work` : `Maintenance is off${unsure}`}
        </Link>
    );
}

export default function Console() {
    return (
        <div className="min-h-dvh">
            <a href="#content" className="sr-only focus:not-sr-only focus:absolute focus:z-20 focus:bg-card focus:p-3">Skip to content</a>
            <header className="flex flex-wrap items-center gap-3 border-b bg-card p-3">
                <strong className="px-2">Platform</strong>
                <MaintenanceState />
                <div className="ml-auto"><AccountMenu /></div>
            </header>
            <div className="md:flex">
                <nav aria-label="Main" className="flex flex-wrap gap-1 p-3 md:w-52 md:shrink-0 md:flex-col md:flex-nowrap">
                    <NavLink to="/platform" end className={navLink}>Overview</NavLink>
                    <NavLink to="/platform/businesses" className={navLink}>Businesses</NavLink>
                    <NavLink to="/platform/people" className={navLink}>People</NavLink>
                    <NavLink to="/platform/plans" className={navLink}>Plans</NavLink>
                    <NavLink to="/platform/payment-notices" className={navLink}>Payment notices</NavLink>
                    <NavLink to="/platform/maintenance" className={navLink}>Maintenance</NavLink>
                </nav>
                <main id="content" tabIndex={-1} className="min-w-0 flex-1 p-6 outline-none">
                    <Routes>
                        <Route index element={<OverviewPage />} />
                        <Route path="businesses" element={<TenantsPage />} />
                        <Route path="businesses/:tenantUuid" element={<TenantPage />} />
                        <Route path="people" element={<UsersPage />} />
                        <Route path="plans" element={<PlansPage />} />
                        <Route path="plans/:planUuid" element={<PlanPage />} />
                        <Route path="payment-notices" element={<WebhooksPage />} />
                        <Route path="maintenance" element={<MaintenancePage />} />
                        <Route path="*" element={<Content title="Page not found"><Link to="/platform" className="underline">Go to the overview</Link></Content>} />
                    </Routes>
                </main>
            </div>
        </div>
    );
}
