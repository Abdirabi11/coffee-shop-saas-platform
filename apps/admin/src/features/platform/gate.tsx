import { lazy, type ReactNode, Suspense } from "react";
import { Navigate, Outlet, useLocation } from "react-router";
import { useAccount } from "@/app/session";

const TWO_FACTOR = "/account/two-factor";

// Its code is asked for only once the gate below lets someone through
const Console = lazy(() => import("./console"));

// To anyone else there is no such page
export function PlatformGate({ notFound }: { notFound: ReactNode }) {
    if (useAccount().globalRole !== "SUPER_ADMIN") return notFound;
    return <Suspense fallback={<p role="status" className="grid min-h-dvh place-items-center text-muted-foreground">Loading…</p>}><Console /></Suspense>;
}

// Who can reach every business needs two-factor sign-in before anything else.
// Only the pages hold to it: the server doesn't ask for it yet.
export function TwoFactorFirst() {
    const { globalRole, has2FA } = useAccount();
    const { pathname } = useLocation();
    return globalRole === "SUPER_ADMIN" && !has2FA && pathname !== TWO_FACTOR ? <Navigate to={TWO_FACTOR} replace /> : <Outlet />;
}
