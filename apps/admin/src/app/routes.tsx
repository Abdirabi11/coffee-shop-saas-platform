import type { ReactNode } from "react";
import { Link, type RouteObject, useRouteError } from "react-router";
import { Content, Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { DevicesPage, PasswordPage, SessionsPage, SignOutEverywherePage, TwoFactorPage } from "@/features/account/account-pages";
import { AcceptInvitePage, ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from "@/features/auth/link-pages";
import { LoginPage } from "@/features/auth/login-page";
import { SignupPage } from "@/features/auth/signup-page";
import { OverviewPage, SelectBusinessPage, StartPage, StorePage, UsePosPage } from "@/features/business/pages";
import { OnboardingPage } from "@/features/onboarding/onboarding-page";
import { BoardPage } from "@/features/orders/board-page";
import { OrderListPage } from "@/features/orders/list-page";
import { OrderPage } from "@/features/orders/order-page";
import { DailyClosePage } from "@/features/reconciliation/daily-close-page";
import { RefundsPage } from "@/features/refunds/refunds-page";
import { MenuPage } from "@/features/menu/menu-page";
import { DrawersPage } from "@/features/drawers/drawers-page";
import { OptionsPage } from "@/features/menu/options-page";
import { PlatformGate, TwoFactorFirst } from "@/features/platform/gate";
import { ShiftsPage } from "@/features/shifts/shifts-page";
import { AddStaffAnywherePage, AddStaffPage } from "@/features/staff/add-page";
import { PersonPage } from "@/features/staff/person-page";
import { AllStaffPage, StoreStaffPage } from "@/features/staff/staff-list";
import { TerminalsPage } from "@/features/terminals/terminals-page";
import { ApprovalsPage } from "@/features/time/approvals-page";
import { SignedInOnly, SignedOutOnly, WithTenant } from "./session";
import { Shell } from "./shell";
import { EnterView, LeaveView, WithViewedTenant } from "./viewing";

function RouteFailed({ inShell = false }: { inShell?: boolean }) {
    console.error(useRouteError());
    const Frame = inShell ? Content : Page;
    return (
        <Frame title="Something went wrong">
            <p>This page stopped working. Reloading it usually helps.</p>
            <div><Button onClick={() => window.location.reload()}>Reload</Button></div>
        </Frame>
    );
}

const NotFound = () => (
    <Page title="Page not found">
        <Link to="/" className="underline">Go to the start page</Link>
    </Page>
);

// Each has its own error boundary, so a broken page leaves the rest standing
const page = (path: string, element: ReactNode): RouteObject => ({ path, element, errorElement: <RouteFailed /> });
const shellPage = (path: string, element: ReactNode): RouteObject => ({ path, element, errorElement: <RouteFailed inShell /> });

export const routes: RouteObject[] = [
    {
        errorElement: <RouteFailed />,
        children: [
            { element: <SignedOutOnly />, children: [page("/login", <LoginPage />), page("/signup", <SignupPage />)] },
            { element: <LeaveView />, children: [
                page("/forgot-password", <ForgotPasswordPage />),
                page("/reset-password", <ResetPasswordPage />),
                page("/verify-email", <VerifyEmailPage />),
                page("/accept-invite", <AcceptInvitePage />),
            ] },
            {
                element: <SignedInOnly />,
                children: [{ element: <TwoFactorFirst />, children: [
                    page("/view-business/:tenantUuid", <EnterView notFound={<NotFound />} />),
                    { element: <LeaveView />, children: [
                        page("/account/password", <PasswordPage />),
                        page("/account/two-factor", <TwoFactorPage />),
                        page("/account/sessions", <SessionsPage />),
                        page("/account/devices", <DevicesPage />),
                        page("/account/sign-out-everywhere", <SignOutEverywherePage />),
                        page("/platform/*", <PlatformGate notFound={<NotFound />} />),
                    ] },
                    {
                        element: <WithTenant />,
                        children: [
                            { element: <LeaveView />, children: [
                                page("/", <StartPage />),
                                page("/onboarding", <OnboardingPage />),
                                page("/select-business", <SelectBusinessPage />),
                                page("/use-pos", <UsePosPage />),
                            ] },
                            {
                                element: <WithViewedTenant><Shell /></WithViewedTenant>,
                                children: [
                                    shellPage("/overview", <OverviewPage />),
                                    shellPage("/staff", <AllStaffPage />),
                                    shellPage("/staff/add", <AddStaffAnywherePage />),
                                    shellPage("/s/:storeUuid", <StorePage />),
                                    shellPage("/s/:storeUuid/orders", <BoardPage />),
                                    shellPage("/s/:storeUuid/orders/:orderUuid", <OrderPage />),
                                    shellPage("/s/:storeUuid/all-orders", <OrderListPage />),
                                    shellPage("/s/:storeUuid/refunds", <RefundsPage />),
                                    shellPage("/s/:storeUuid/drawers", <DrawersPage />),
                                    shellPage("/s/:storeUuid/daily-close", <DailyClosePage />),
                                    shellPage("/s/:storeUuid/menu", <MenuPage />),
                                    shellPage("/s/:storeUuid/menu/options", <OptionsPage />),
                                    shellPage("/s/:storeUuid/staff", <StoreStaffPage />),
                                    shellPage("/s/:storeUuid/staff/add", <AddStaffPage />),
                                    shellPage("/s/:storeUuid/staff/:userUuid", <PersonPage />),
                                    shellPage("/s/:storeUuid/shifts", <ShiftsPage />),
                                    shellPage("/s/:storeUuid/approvals", <ApprovalsPage />),
                                    shellPage("/s/:storeUuid/tills", <TerminalsPage />),
                                ],
                            },
                        ],
                    },
                ] }],
            },
            { path: "*", element: <NotFound /> },
        ],
    },
];
