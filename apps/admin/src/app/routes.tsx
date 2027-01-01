import type { ReactNode } from "react";
import { Link, type RouteObject, useRouteError } from "react-router";
import { Content, Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { DevicesPage, PasswordPage, SessionsPage, SignOutEverywherePage, TwoFactorPage } from "@/features/account/account-pages";
import { AcceptInvitePage, ForgotPasswordPage, ResetPasswordPage, VerifyEmailPage } from "@/features/auth/link-pages";
import { LoginPage } from "@/features/auth/login-page";
import { SignupPage } from "@/features/auth/signup-page";
import { OverviewPage, PlatformPage, SelectBusinessPage, StartPage, StorePage, UsePosPage } from "@/features/business/pages";
import { OnboardingPage } from "@/features/onboarding/onboarding-page";
import { SignedInOnly, SignedOutOnly, WithTenant } from "./session";
import { Shell } from "./shell";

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
            page("/forgot-password", <ForgotPasswordPage />),
            page("/reset-password", <ResetPasswordPage />),
            page("/verify-email", <VerifyEmailPage />),
            page("/accept-invite", <AcceptInvitePage />),
            {
                element: <SignedInOnly />,
                children: [
                    page("/account/password", <PasswordPage />),
                    page("/account/two-factor", <TwoFactorPage />),
                    page("/account/sessions", <SessionsPage />),
                    page("/account/devices", <DevicesPage />),
                    page("/account/sign-out-everywhere", <SignOutEverywherePage />),
                    page("/platform", <PlatformPage />),
                    {
                        element: <WithTenant />,
                        children: [
                            page("/", <StartPage />),
                            page("/onboarding", <OnboardingPage />),
                            page("/select-business", <SelectBusinessPage />),
                            page("/use-pos", <UsePosPage />),
                            { element: <Shell />, children: [shellPage("/overview", <OverviewPage />), shellPage("/s/:storeUuid", <StorePage />)] },
                        ],
                    },
                ],
            },
            { path: "*", element: <NotFound /> },
        ],
    },
];
