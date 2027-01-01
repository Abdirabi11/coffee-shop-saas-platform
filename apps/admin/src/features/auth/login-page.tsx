import { useState } from "react";
import { ApiError, endpoints, type LoginOutcome } from "@coffee-shop/api-client";
import { useApi } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useLocation } from "react-router";
import { z } from "zod";
import { useAdmin } from "@/app/session";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { useResend } from "@/lib/use-resend";
import { useSubmit } from "@/lib/use-submit";
import { codeField, identifierField, phoneField } from "./identifier";

type Step =
    | { name: "password"; error?: unknown }
    | { name: "phone" }
    | { name: "code"; phoneNumber: string; attemptUuid: string }
    | { name: "second-factor"; tempToken: string };

export function LoginPage() {
    const [step, setStep] = useState<Step>({ name: "password" });
    const { signedIn } = useAdmin();
    // Signed in: the route sends them on (SignedOutOnly)
    const finish = (outcome: LoginOutcome) =>
        outcome.requires2FA ? setStep({ name: "second-factor", tempToken: outcome.tempToken }) : signedIn();
    const usePassword = () => setStep({ name: "password" });

    switch (step.name) {
        case "password":
            return <PasswordStep earlierError={step.error} onDone={finish} onUseCode={() => setStep({ name: "phone" })} />;
        case "phone":
            return <PhoneStep onSent={(sent) => setStep({ name: "code", ...sent })} onUsePassword={usePassword} />;
        case "code":
            return <CodeStep {...step} onDone={finish} onOtherPhone={() => setStep({ name: "phone" })} />;
        case "second-factor":
            return <SecondFactorStep tempToken={step.tempToken} onDone={signedIn} onStartAgain={(error) => setStep({ name: "password", error })} />;
    }
}

const passwordForm = z.object({ identifier: identifierField, password: z.string().min(1, "Enter your password") });

function PasswordStep({ earlierError, onDone, onUseCode }: { earlierError?: unknown; onDone: (outcome: LoginOutcome) => void; onUseCode: () => void }) {
    const { search } = useLocation(); // keeps returnTo
    const { session } = useApi();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(passwordForm), defaultValues: { identifier: "", password: "" } });
    const send = handleSubmit(async ({ identifier, password }) => {
        const outcome = await submit(() => session.loginWithPassword({ ...identifier, password }));
        if (outcome) onDone(outcome);
    });
    return (
        <Page title="Sign in">
            <FormError error={error ?? earlierError} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Email or phone" autoComplete="username" autoFocus={!earlierError} error={errors.identifier?.message} {...register("identifier")} />
                <Field label="Password" type="password" autoComplete="current-password" error={errors.password?.message} {...register("password")} />
                <Button type="submit" disabled={blocked}>Sign in</Button>
            </form>
            <Button variant="link" onClick={onUseCode}>Use a code instead</Button>
            <nav aria-label="Other ways in" className="flex justify-between text-sm">
                <Link to="/forgot-password" className="underline">Forgot your password?</Link>
                <Link to={`/signup${search}`} className="underline">Create an account</Link>
            </nav>
        </Page>
    );
}

const phoneForm = z.object({ phoneNumber: phoneField });

function PhoneStep({ onSent, onUsePassword }: { onSent: (sent: { phoneNumber: string; attemptUuid: string }) => void; onUsePassword: () => void }) {
    const { client } = useApi();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(phoneForm), defaultValues: { phoneNumber: "" } });
    const send = handleSubmit(async (body) => {
        const sent = await submit(() => client.request(endpoints.auth.requestLoginCode, { body }));
        if (sent) onSent({ ...body, ...sent });
    });
    return (
        <Page title="Sign in with a code">
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Phone number" type="tel" autoComplete="tel" autoFocus hint="With its country code, like +252 61 234 5678" error={errors.phoneNumber?.message} {...register("phoneNumber")} />
                <Button type="submit" disabled={blocked}>Send code</Button>
            </form>
            <Button variant="link" onClick={onUsePassword}>Use your password instead</Button>
        </Page>
    );
}

const codeForm = z.object({ code: codeField });

function CodeStep({ phoneNumber, attemptUuid: firstAttempt, onDone, onOtherPhone }: {
    phoneNumber: string;
    attemptUuid: string;
    onDone: (outcome: LoginOutcome) => void;
    onOtherPhone: () => void;
}) {
    const { client, session } = useApi();
    const [attemptUuid, setAttempt] = useState(firstAttempt);
    const check = useSubmit();
    const { register, handleSubmit, reset, setFocus, formState: { errors } } = useForm({ resolver: zodResolver(codeForm), defaultValues: { code: "" } });

    const send = handleSubmit(async ({ code }) => {
        const outcome = await check.submit(() => session.loginWithCode({ attemptUuid, code }));
        if (outcome) onDone(outcome);
    });
    const resend = useResend(async () => {
        setAttempt((await client.request(endpoints.auth.requestLoginCode, { body: { phoneNumber } })).attemptUuid);
        check.clear();
        reset();
        setFocus("code");
    });
    return (
        <Page title="Enter the code">
            <p>We sent a 6-digit code to {phoneNumber}.</p>
            <FormError error={resend.error ?? check.error} secondsLeft={resend.error ? resend.secondsLeft : check.secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus error={errors.code?.message} {...register("code")} />
                <Button type="submit" disabled={check.blocked}>Sign in</Button>
            </form>
            {resend.button}
            <Button variant="link" onClick={onOtherPhone}>Use another phone number</Button>
        </Page>
    );
}

const backupForm = z.object({ code: z.string().trim().min(1, "Enter one of your backup codes") });

function SecondFactorStep({ tempToken, onDone, onStartAgain }: { tempToken: string; onDone: () => void; onStartAgain: (error?: unknown) => void }) {
    const { session } = useApi();
    const [isBackupCode, setBackup] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(isBackupCode ? backupForm : codeForm), defaultValues: { code: "" } });

    const send = handleSubmit(async ({ code }) => {
        const done = await submit(() => session.verifySecondFactor({ tempToken, code, isBackupCode }).catch((failure: unknown) => {
            // This sign-in is over, whatever code comes next
            if (failure instanceof ApiError && failure.code === "INVALID_TEMP_TOKEN") onStartAgain(failure);
            throw failure;
        }));
        if (done) onDone();
    });
    return (
        <Page title="Two-factor sign-in">
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                {isBackupCode
                    ? <Field key="backup" label="Backup code" autoComplete="off" autoFocus hint="Each one works once" error={errors.code?.message} {...register("code")} />
                    : <Field key="app" label="Code from your authenticator app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus error={errors.code?.message} {...register("code")} />}
                <Button type="submit" disabled={blocked}>Continue</Button>
            </form>
            <Button variant="link" onClick={() => { setBackup(!isBackupCode); reset(); }}>
                {isBackupCode ? "Use your authenticator app" : "Use a backup code"}
            </Button>
            <Button variant="link" onClick={() => onStartAgain()}>Start again</Button>
        </Page>
    );
}
