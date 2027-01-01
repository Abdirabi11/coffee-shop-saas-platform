import { useState } from "react";
import { ApiError, endpoints, schemas } from "@coffee-shop/api-client";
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
import { codeField, newPhoneField } from "./identifier";

// The server takes the code and the details in one request, so they are asked
// for together. The password is a second request, signed in by then.
export function SignupPage() {
    const [phoneNumber, setPhone] = useState<string>();
    const [passwordError, setPasswordError] = useState<unknown>();
    if (passwordError) return <PasswordStep earlierError={passwordError} />;
    return phoneNumber ? <DetailsStep phoneNumber={phoneNumber} onPasswordFailed={setPasswordError} onOtherPhone={() => setPhone(undefined)} /> : <PhoneStep onSent={setPhone} />;
}

function SignInLink() {
    const { search } = useLocation(); // keeps returnTo
    return <p className="text-sm">Already have an account? <Link to={`/login${search}`} className="underline">Sign in</Link></p>;
}

const phoneForm = z.object({ phoneNumber: newPhoneField });

function PhoneStep({ onSent }: { onSent: (phoneNumber: string) => void }) {
    const { client } = useApi();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(phoneForm), defaultValues: { phoneNumber: "" } });
    const send = handleSubmit((body) => submit(async () => {
        await client.request(endpoints.auth.requestSignupCode, { body });
        onSent(body.phoneNumber);
    }));
    return (
        <Page title="Create your account">
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Phone number" type="tel" autoComplete="tel" autoFocus hint="With its country code, like +252 61 234 5678" error={errors.phoneNumber?.message} {...register("phoneNumber")} />
                <Button type="submit" disabled={blocked}>Send code</Button>
            </form>
            <SignInLink />
        </Page>
    );
}

const detailsForm = z.object({
    code: codeField,
    firstName: z.string().trim().min(1, "Enter your first name").max(100),
    lastName: z.string().trim().min(1, "Enter your last name").max(100),
    email: z.string().trim().pipe(z.email("That doesn't look like an email address")),
    password: schemas.newPassword,
});

const alreadySet = (error: unknown) => error instanceof ApiError && error.code === "PASSWORD_ALREADY_SET";

function DetailsStep({ phoneNumber, onPasswordFailed, onOtherPhone }: { phoneNumber: string; onPasswordFailed: (error: unknown) => void; onOtherPhone: () => void }) {
    const { client, session } = useApi();
    const { signedIn } = useAdmin();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const resend = useResend(() => client.request(endpoints.auth.requestSignupCode, { body: { phoneNumber } }));
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(detailsForm), defaultValues: { code: "", firstName: "", lastName: "", email: "", password: "" } });
    const send = handleSubmit(({ password, ...details }) => submit(async () => {
        await session.signUp({ phoneNumber, ...details });
        try {
            await client.request(endpoints.auth.setPassword, { body: { newPassword: password } });
        } catch (failure) {
            // The account exists now: only the password is left to do
            if (!alreadySet(failure)) return onPasswordFailed(failure);
        }
        signedIn();
    }));
    return (
        <Page title="Your details">
            <p>We sent a 6-digit code to {phoneNumber}.</p>
            <FormError error={error ?? resend.error} secondsLeft={error ? secondsLeft : resend.secondsLeft} />
            <form noValidate onSubmit={send} className="grid gap-4">
                <Field label="Code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus error={errors.code?.message} {...register("code")} />
                <Field label="First name" autoComplete="given-name" error={errors.firstName?.message} {...register("firstName")} />
                <Field label="Last name" autoComplete="family-name" error={errors.lastName?.message} {...register("lastName")} />
                <Field label="Email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
                <Field label="Password" type="password" autoComplete="new-password" hint="At least 8 characters" error={errors.password?.message} {...register("password")} />
                <Button type="submit" disabled={blocked}>Create account</Button>
            </form>
            {resend.button}
            <Button variant="link" onClick={onOtherPhone}>Use another phone number</Button>
        </Page>
    );
}

const passwordForm = z.object({ newPassword: schemas.newPassword });

function PasswordStep({ earlierError }: { earlierError: unknown }) {
    const { client } = useApi();
    const { signedIn } = useAdmin();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(passwordForm), defaultValues: { newPassword: "" } });
    const save = handleSubmit((body) => submit(async () => {
        await client.request(endpoints.auth.setPassword, { body }).catch((failure: unknown) => {
            if (!alreadySet(failure)) throw failure;
        });
        signedIn();
    }));
    return (
        <Page title="Choose a password">
            <p>Your account is ready, but your password wasn't saved.</p>
            <FormError error={error ?? earlierError} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Password" type="password" autoComplete="new-password" hint="At least 8 characters" error={errors.newPassword?.message} {...register("newPassword")} />
                <Button type="submit" disabled={blocked}>Save password</Button>
            </form>
            <Button variant="link" onClick={signedIn}>Do this later</Button>
        </Page>
    );
}
