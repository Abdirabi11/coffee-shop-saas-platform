import { useState } from "react";
import { schemas } from "@coffee-shop/api-client";
import { useBanUser, usePlatformUsers, useUnbanUser } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link } from "react-router";
import { useAccount } from "@/app/session";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { cell, day, Pages, Search } from "./list-parts";

type User = schemas.PlatformUser;
const nameOf = ({ firstName, lastName, phoneNumber }: User) => `${firstName} ${lastName}`.trim() || phoneNumber;
// Elsewhere this code is about signing in
const MESSAGES = { USER_NOT_FOUND: "This person isn't there any more." };

export function UsersPage() {
    // Not in the address: what is searched for here is people's emails and phone numbers
    const [{ search, banned, offset }, setList] = useState({ search: "", banned: false, offset: 0 });
    const users = usePlatformUsers({ offset, ...(search && { search }), ...(banned && { banned }) });
    return (
        <Content title="People">
            <div className="flex flex-wrap items-start gap-4">
                <Search label="Find a person" hint="Name, email or phone number" value={search} onSearch={(value) => setList({ search: value, banned, offset: 0 })} />
                <Select label="Show" options={[["all", "Everyone"], ["banned", "Banned"]]} value={banned ? "banned" : "all"} onChange={(event) => setList({ search, banned: event.target.value === "banned", offset: 0 })} />
            </div>
            <QueryView query={users}>
                {({ users: rows, pagination }) => rows.length === 0 ? <p>{offset > 0 ? "There are no more." : banned && !search ? "Nobody is banned." : "Nobody matches."}</p> : (
                    <>
                        <div className="overflow-x-auto rounded-lg border bg-card">
                            <table className="w-full text-sm">
                                <thead><tr>{["Person", "Businesses", "Last sign-in", "Status"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                                <tbody>{rows.map((user) => <Row key={user.uuid} user={user} />)}</tbody>
                            </table>
                        </div>
                        <Pages {...pagination} offset={offset} onMove={(next) => setList({ search, banned, offset: next })} />
                    </>
                )}
            </QueryView>
        </Content>
    );
}

function Row({ user }: { user: User }) {
    const { uuid: me } = useAccount();
    const { email, phoneNumber, memberships, lastLoginAt, isBanned, bannedAt, banReason, globalRole } = user;
    return (
        <tr>
            <th scope="row" className={`${cell} font-normal`}>{nameOf(user)}<br /><span className="text-muted-foreground">{[email, phoneNumber].filter(Boolean).join(", ")}</span></th>
            <td className={cell}>{memberships.length === 0 ? "–" : <ul>{memberships.map(({ tenant }) => <li key={tenant.uuid}><Link to={`/platform/businesses/${tenant.uuid}`} className="underline">{tenant.name}</Link></li>)}</ul>}</td>
            <td className={cell}>{lastLoginAt ? day(lastLoginAt) : "Never"}</td>
            <td className={cell}>
                {isBanned && <p><strong>Banned</strong>{bannedAt && ` since ${day(bannedAt)}`}{banReason && `: ${banReason}`}</p>}
                {isBanned ? <Unban user={user} /> : user.uuid === me ? "You" : globalRole === "SUPER_ADMIN" ? "Platform admin" : <Ban user={user} />}
            </td>
        </tr>
    );
}

function Ban({ user }: { user: User }) {
    const [open, setOpen] = useState(false);
    const ban = useBanUser(user.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(schemas.reasonBody), defaultValues: { reason: "" } });
    const save = handleSubmit((body) => submit(() => ban.mutateAsync(body)));
    return (
        <Dialog trigger="Ban…" label={`Ban ${nameOf(user)}`} title={`Ban ${nameOf(user)}?`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">They are signed out everywhere and can't sign in to any business, nor as a customer.{user.memberships.length > 0 && " Their businesses go on without them."}</p>
            <FormError error={error} secondsLeft={secondsLeft} messages={MESSAGES} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Why" hint="Kept for other platform admins. The person isn't told." error={errors.reason?.message} {...register("reason")} />
                <Button type="submit" disabled={blocked}>Ban this person</Button>
            </form>
        </Dialog>
    );
}

function Unban({ user }: { user: User }) {
    const [open, setOpen] = useState(false);
    const unban = useUnbanUser(user.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    return (
        <Dialog trigger="Lift the ban…" label={`Lift the ban on ${nameOf(user)}`} title={`Lift the ban on ${nameOf(user)}?`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); clear(); }}>
            <p className="text-sm">They can sign in again, with the password they had.</p>
            <FormError error={error} secondsLeft={secondsLeft} messages={MESSAGES} />
            <Button disabled={blocked} onClick={() => void submit(() => unban.mutateAsync())}>Lift the ban</Button>
        </Dialog>
    );
}
