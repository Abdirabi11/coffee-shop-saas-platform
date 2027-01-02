import { type ReactNode, useState } from "react";
import { ApiError, endpoints, schemas } from "@coffee-shop/api-client";
import { myKeys, useApi, useDevices, useRevokeDevice, useRevokeSession, useSessions } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, NavLink } from "react-router";
import { z } from "zod";
import { useAccount, useAdmin } from "@/app/session";
import { ACCOUNT_PAGES, SignedInFooter } from "@/app/shell";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { codeField } from "@/features/auth/identifier";

// Works without a business too, so it isn't in the shell
function AccountPage({ title, children }: { title: string; children: ReactNode }) {
    const { globalRole, has2FA } = useAccount();
    const held = globalRole === "SUPER_ADMIN" && !has2FA; // TwoFactorFirst leads every other page here
    return (
        <Page title={title} wide>
            {held ? <p role="status">You run the platform, so two-factor sign-in comes first. Everything else opens once it is on.</p> : <nav aria-label="Your account" className="flex flex-wrap gap-4 text-sm">
                {ACCOUNT_PAGES.map(({ path, name }) => <NavLink key={path} to={path} className="underline aria-[current=page]:font-semibold aria-[current=page]:no-underline">{name}</NavLink>)}
                <Link to="/" className="ml-auto underline">Back to work</Link>
            </nav>}
            {children}
            <SignedInFooter />
        </Page>
    );
}

const when = (iso: string) => new Date(iso).toLocaleString();

const changeForm = z.object({ currentPassword: z.string().min(1, "Enter your current password"), newPassword: schemas.newPassword });
const setForm = z.object({ currentPassword: z.string(), newPassword: schemas.newPassword });

// /auth/me doesn't say whether there is a password, so the answer to the
// first try does
export function PasswordPage() {
    const { client, session } = useApi();
    const [first, setFirst] = useState(false);
    const [done, setDone] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(first ? setForm : changeForm), defaultValues: { currentPassword: "", newPassword: "" } });
    const save = handleSubmit(async ({ currentPassword, newPassword }) => {
        setDone(false);
        const saved = await submit(async () => {
            try {
                if (first) await client.request(endpoints.auth.setPassword, { body: { newPassword } });
                else await session.changePassword({ currentPassword, newPassword });
            } catch (failure) {
                if (failure instanceof ApiError && failure.code === "NO_PASSWORD_SET") setFirst(true);
                if (failure instanceof ApiError && failure.code === "PASSWORD_ALREADY_SET") setFirst(false);
                throw failure;
            }
            return true;
        });
        if (!saved) return;
        reset();
        setFirst(false);
        setDone(true);
    });
    return (
        <AccountPage title="Password">
            <FormError error={error} secondsLeft={secondsLeft} />
            {done && <p role="status">Your password is saved.</p>}
            <form noValidate onSubmit={save} className="grid gap-4">
                {!first && <Field label="Current password" type="password" autoComplete="current-password" error={errors.currentPassword?.message} {...register("currentPassword")} />}
                <Field label="New password" type="password" autoComplete="new-password" hint={first ? "At least 8 characters" : "At least 8 characters. Your other sessions will be signed out."} error={errors.newPassword?.message} {...register("newPassword")} />
                <Button type="submit" disabled={blocked}>Save password</Button>
            </form>
            <Button variant="link" onClick={() => setFirst(!first)}>{first ? "I already have a password" : "I don't have a password yet"}</Button>
        </AccountPage>
    );
}

const codeForm = z.object({ code: codeField });

export function TwoFactorPage() {
    const { has2FA } = useAccount();
    const { client } = useApi();
    const { queries } = useAdmin();
    const [setup, setSetup] = useState<z.output<typeof schemas.twoFactorSetup>>();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(codeForm), defaultValues: { code: "" } });
    const begin = async () => setSetup(await submit(() => client.request(endpoints.auth.setUpTwoFactor)));
    const enable = handleSubmit((body) => submit(async () => {
        await client.request(endpoints.auth.enableTwoFactor, { body });
        await queries.invalidateQueries({ queryKey: myKeys.account });
    }));
    return (
        <AccountPage title="Two-factor sign-in">
            <FormError error={error} secondsLeft={secondsLeft} />
            {has2FA && <p role="status">Two-factor sign-in is on. You're asked for a code from your authenticator app each time you sign in.</p>}
            {!has2FA && !setup && (
                <>
                    <p>Protect your account with a code from an authenticator app, as well as your password.</p>
                    <Button disabled={blocked} onClick={() => void begin()}>Set up</Button>
                </>
            )}
            {!has2FA && setup && (
                <>
                    <p>1. Scan this with your authenticator app, or type in the key.</p>
                    <img src={setup.qrCode} alt="QR code for your authenticator app" className="size-44" />
                    <p className="font-mono text-sm break-all">{setup.secret}</p>
                    <p>2. Keep these backup codes somewhere safe. Each works once, and they aren't shown again.</p>
                    <ul aria-label="Backup codes" className="grid grid-cols-2 gap-1 font-mono text-sm">{setup.backupCodes.map((code) => <li key={code}>{code}</li>)}</ul>
                    <form noValidate onSubmit={enable} className="grid gap-4">
                        <Field label="3. Code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6} error={errors.code?.message} {...register("code")} />
                        <Button type="submit" disabled={blocked}>Turn on</Button>
                    </form>
                </>
            )}
        </AccountPage>
    );
}

type Device = { uuid: string; deviceName: string | null; deviceBrowser: string | null; deviceOS: string | null; deviceType: string };
const nameOf = ({ deviceName, deviceBrowser, deviceOS, deviceType }: Device) =>
    deviceName ?? ([deviceBrowser, deviceOS].filter(Boolean).join(" on ") || deviceType);

function Row({ name, detail, action, onAction, disabled }: { name: string; detail: string; action: string; onAction: () => void; disabled: boolean }) {
    return (
        <li className="flex items-center justify-between gap-4 border-b py-3">
            <div><p>{name}</p><p className="text-sm text-muted-foreground">{detail}</p></div>
            <Button variant="outline" disabled={disabled} aria-label={`${action}: ${name}, ${detail}`} onClick={onAction}>{action}</Button>
        </li>
    );
}

export function SessionsPage() {
    const sessions = useSessions();
    const end = useRevokeSession();
    return (
        <AccountPage title="Sessions">
            <p>Where you're signed in. This browser is one of them.</p>
            <FormError error={end.error} />
            <QueryView query={sessions} empty="No sessions.">
                {(rows) => <ul>{rows.map((row) => <Row key={row.uuid} name={nameOf(row)} detail={`${row.ipAddress}, active ${when(row.lastActivityAt)}`} action="End" disabled={end.isPending} onAction={() => end.mutate(row.uuid)} />)}</ul>}
            </QueryView>
            <Link to="/account/sign-out-everywhere" className="underline">Sign out everywhere</Link>
        </AccountPage>
    );
}

export function DevicesPage() {
    const devices = useDevices();
    const remove = useRevokeDevice();
    return (
        <AccountPage title="Devices">
            <p>Devices you've signed in on. Removing one also ends its sessions.</p>
            <FormError error={remove.error} />
            {remove.data?.sessionsMatched === false && <p role="status">Removed, but its sessions couldn't be told apart. End them under Sessions.</p>}
            <QueryView query={devices} empty="No devices.">
                {(rows) => <ul>{rows.map((row) => <Row key={row.uuid} name={nameOf(row)} detail={`last used ${when(row.lastSeenAt)}`} action="Remove" disabled={remove.isPending} onAction={() => remove.mutate(row.uuid)} />)}</ul>}
            </QueryView>
        </AccountPage>
    );
}

export function SignOutEverywherePage() {
    const { session } = useApi();
    const { leave } = useAdmin();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    return (
        <AccountPage title="Sign out everywhere">
            <FormError error={error} secondsLeft={secondsLeft} />
            <p>This ends every session you have, on this and all other devices.</p>
            <Button disabled={blocked} onClick={() => void submit(() => leave(session.signOutEverywhere))}>Sign out everywhere</Button>
        </AccountPage>
    );
}
