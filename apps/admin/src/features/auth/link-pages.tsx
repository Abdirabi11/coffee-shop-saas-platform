import { useState } from "react";
import { ApiError, endpoints, schemas } from "@coffee-shop/api-client";
import { myKeys, useApi } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useNavigate } from "react-router";
import { z } from "zod";
import { Settled, useAccount, useAdmin, useSessionStatus, WithAccount } from "@/app/session";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { forgetLinkToken, linkToken } from "@/lib/link-token";
import { useSubmit } from "@/lib/use-submit";
import { newPhoneField } from "./identifier";

// The pages emailed links lead to, and the one that asks for such a link.
// They work whether or not someone is signed in.

const BrokenLink = ({ children }: { children: string }) => (
    <Page title="This link isn't complete">
        <p>{children}</p>
        <Link to="/" className="underline">Go to the start page</Link>
    </Page>
);

const emailForm = z.object({ email: z.string().trim().pipe(z.email("That doesn't look like an email address")) });

export function ForgotPasswordPage() {
    const { client } = useApi();
    const [sent, setSent] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(emailForm), defaultValues: { email: "" } });
    const send = handleSubmit((body) => submit(async () => {
        await client.request(endpoints.auth.forgotPassword, { body });
        setSent(true);
    }));
    if (sent) {
        return (
            <Page key="sent" title="Check your email">
                <p>If there's an account with that address, we've sent it a link to choose a new password. It works for one hour.</p>
                <Link to="/login" className="underline">Back to sign in</Link>
            </Page>
        );
    }
    return (
        <Page key="ask" title="Forgot your password?">
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Email" type="email" autoComplete="email" autoFocus error={errors.email?.message} {...register("email")} />
                <Button type="submit" disabled={blocked}>Email me a link</Button>
            </form>
            <Link to="/login" className="underline">Back to sign in</Link>
        </Page>
    );
}

const resetForm = z.object({ newPassword: schemas.newPassword });

export function ResetPasswordPage() {
    const [token] = useState(() => linkToken("/reset-password"));
    const { client, session } = useApi();
    const { leave } = useAdmin();
    const signedIn = useSessionStatus() === "signed-in";
    const [done, setDone] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(resetForm), defaultValues: { newPassword: "" } });
    if (!token) return <BrokenLink>Open the link in your email again, or ask for a new one.</BrokenLink>;

    const save = handleSubmit(({ newPassword }) => submit(async () => {
        await client.request(endpoints.auth.resetPassword, { body: { token, newPassword } });
        forgetLinkToken();
        setDone(true);
        // The server has ended that account's sessions; this may be one
        if (signedIn) await leave(session.signOut);
    }));
    if (done) {
        return (
            <Page key="done" title="Password changed">
                <p>You were signed out everywhere. Sign in with your new password.</p>
                <Link to="/login" className="underline">Sign in</Link>
            </Page>
        );
    }
    return (
        <Page key="form" title="Choose a new password">
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="New password" type="password" autoComplete="new-password" autoFocus hint="At least 8 characters" error={errors.newPassword?.message} {...register("newPassword")} />
                <Button type="submit" disabled={blocked}>Save password</Button>
            </form>
            <Link to="/forgot-password" className="underline">Ask for a new link</Link>
        </Page>
    );
}

// A button, not at once: the token works a single time, and mail scanners
// open links too
export function VerifyEmailPage() {
    const [token] = useState(() => linkToken("/verify-email"));
    const { client } = useApi();
    const { queries } = useAdmin();
    const [email, setEmail] = useState<string | null>();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    if (!token) return <BrokenLink>Open the link in your email again.</BrokenLink>;
    const confirm = () => submit(async () => {
        const verified = await client.request(endpoints.auth.verifyEmail, { query: { token } });
        forgetLinkToken();
        setEmail(verified.email);
        await queries.invalidateQueries({ queryKey: myKeys.account });
    });
    return email === undefined
        ? (
            <Page key="ask" title="Confirm your email">
                <FormError error={error} secondsLeft={secondsLeft} />
                <p>Press the button to confirm that this address is yours.</p>
                <Button disabled={blocked} onClick={() => void confirm()}>Confirm my email</Button>
            </Page>
        )
        : (
            <Page key="done" title="Email confirmed">
                <p>{email ?? "Your address"} is confirmed.</p>
                <Link to="/" className="underline">Continue</Link>
            </Page>
        );
}

const SIGN_IN_AND_RETURN = "/login?returnTo=%2Faccept-invite";

export function AcceptInvitePage() {
    const [token] = useState(() => linkToken("/accept-invite"));
    if (!token || !schemas.acceptInvitationBody.safeParse({ token }).success) {
        return <BrokenLink>Open the link in your invitation email again. If it still doesn't work, ask for a new invitation.</BrokenLink>;
    }
    return <Settled>{(signedIn) => (signedIn ? <WithAccount><AcceptAsCurrent token={token} /></WithAccount> : <AcceptAsNew token={token} />)}</Settled>;
}

function AcceptAsCurrent({ token }: { token: string }) {
    const { email, phoneNumber } = useAccount();
    const { client, session } = useApi();
    const { leave, switchTenant } = useAdmin();
    const navigate = useNavigate();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const who = email ?? phoneNumber;
    const accept = () => submit(async () => {
        const { tenantUuid } = await client.request(endpoints.invitations.accept, { body: { token } });
        forgetLinkToken();
        await switchTenant(tenantUuid, () => navigate("/", { replace: true }));
    });
    return (
        <Page title="Join the business">
            <FormError error={error} secondsLeft={secondsLeft} />
            <p>You're signed in as {who}.</p>
            <Button disabled={blocked} onClick={() => void accept()}>Accept as {who}</Button>
            <Button variant="link" onClick={() => void leave(session.signOut)}>Use another account</Button>
        </Page>
    );
}

const accountForm = z.object({
    firstName: z.string().trim().min(1, "Enter your first name").max(100),
    lastName: z.string().trim().min(1, "Enter your last name").max(100),
    phoneNumber: newPhoneField,
    password: schemas.newPassword,
});

function AcceptAsNew({ token }: { token: string }) {
    const { client, session } = useApi();
    const { signedIn } = useAdmin();
    const navigate = useNavigate();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(accountForm), defaultValues: { firstName: "", lastName: "", phoneNumber: "", password: "" } });
    const join = handleSubmit((details) => submit(async () => {
        await client.request(endpoints.invitations.acceptWithNewAccount, { body: { token, ...details } });
        forgetLinkToken();
        // That made the account but didn't sign in. If this fails, the login
        // page is where they need to be anyway.
        const outcome = await session.loginWithPassword({ phoneNumber: details.phoneNumber, password: details.password }).catch(() => null);
        await navigate("/login", { replace: true });
        if (outcome && !outcome.requires2FA) signedIn();
    }));
    const exists = error instanceof ApiError && error.code === "ACCOUNT_EXISTS";
    return (
        <Page title="Join the business">
            <FormError error={error} secondsLeft={secondsLeft} />
            {exists && <Button asChild><Link to={SIGN_IN_AND_RETURN}>Sign in to accept</Link></Button>}
            <p>Create your account to accept the invitation.</p>
            <form noValidate onSubmit={join} className="grid gap-4">
                <Field label="First name" autoComplete="given-name" autoFocus error={errors.firstName?.message} {...register("firstName")} />
                <Field label="Last name" autoComplete="family-name" error={errors.lastName?.message} {...register("lastName")} />
                <Field label="Phone number" type="tel" autoComplete="tel" hint="With its country code, like +252 61 234 5678" error={errors.phoneNumber?.message} {...register("phoneNumber")} />
                <Field label="Password" type="password" autoComplete="new-password" hint="At least 8 characters" error={errors.password?.message} {...register("password")} />
                <Button type="submit" disabled={blocked}>Create account and join</Button>
            </form>
            {!exists && <p className="text-sm">Already have an account? <Link to={SIGN_IN_AND_RETURN} className="underline">Sign in</Link></p>}
        </Page>
    );
}
