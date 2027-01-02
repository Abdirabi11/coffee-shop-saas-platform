import { useState } from "react";
import { formatMoney, parseMoneyInput, type schemas } from "@coffee-shop/api-client";
import { useSetPin, useSetStoreRole, useStaffProfile, useTerminate, useUpdateStaff } from "@coffee-shop/api-client/react";
import { StoreRole } from "@coffee-shop/shared-types";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useParams } from "react-router";
import { z } from "zod";
import { useAccount, useReadOnly } from "@/app/session";
import { useMembership } from "@/app/shell";
import { type Store, StoreContent } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { payField } from "./add-page";
import { roleLabel, roleOptions, statusLabel } from "./labels";
import { notSame, PinFields, pinForm, samePin } from "./pin-fields";
import { canChangeAt, canChangeEverywhere, rolesToGive } from "./ranks";

type Profile = schemas.StaffProfile;

export const PersonPage = () => (
    <StoreContent title="Staff member">
        {(store) => <Loaded store={store} />}
    </StoreContent>
);

function Loaded({ store }: { store: Store }) {
    const { userUuid = "" } = useParams();
    // Here, because the person's details go away once they have left
    const [ended, setEnded] = useState<Ended>();
    return (
        <>
            <Link to={`/s/${store.uuid}/staff`} className="text-sm underline">Staff at {store.name}</Link>
            {ended?.userUuid === userUuid
                ? <EndResult {...ended} />
                : <StaffProfile key={userUuid} userUuid={userUuid} store={store} onEnded={setEnded} />}
        </>
    );
}

function StaffProfile({ userUuid, store, onEnded }: { userUuid: string; store: Store; onEnded: (ended: Ended) => void }) {
    return <QueryView query={useStaffProfile(userUuid)}>{(person) => <Details person={person} store={store} onEnded={onEnded} />}</QueryView>;
}

function Details({ person, store, onEnded }: { person: Profile; store: Store; onEnded: (ended: Ended) => void }) {
    const { uuid: me } = useAccount();
    const membership = useMembership();
    const readOnly = useReadOnly();
    if (!membership) return null;
    const here = person.stores.find(({ store: { uuid } }) => uuid === store.uuid);
    const everywhere = !readOnly && canChangeEverywhere(membership, me, person);
    const editable = !readOnly && store.managed && canChangeAt(membership, me, person, store.uuid);
    const pay = person.member?.payRate;
    return (
        <div className="grid max-w-xl gap-6">
            <h2 className="text-lg font-medium">{person.firstName} {person.lastName}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                <dt className="text-muted-foreground">Status</dt><dd>{person.member ? statusLabel(person.employmentStatus) : "No longer works for this business"}</dd>
                <dt className="text-muted-foreground">Phone</dt><dd>{person.phoneNumber}</dd>
                <dt className="text-muted-foreground">Email</dt><dd>{person.email ?? "None"}</dd>
                {person.member && person.member.role !== "STAFF" && <><dt className="text-muted-foreground">In the business</dt><dd>{roleLabel(person.member.role)}</dd></>}
                <dt className="text-muted-foreground">Works at</dt>
                <dd>{person.stores.length === 0 ? "No store" : <ul>{person.stores.map(({ role, store: { uuid, name } }) => <li key={uuid}>{name}: {roleLabel(role)}</li>)}</ul>}</dd>
                {person.member && <><dt className="text-muted-foreground">PIN</dt><dd>{person.hasPin ? "Set" : <strong>Needs PIN</strong>}</dd></>}
                {pay !== undefined && <><dt className="text-muted-foreground">Pay</dt><dd>{pay === null ? "Not set" : `${formatMoney(pay, "USD")} an hour`}</dd></>}
            </dl>
            {person.uuid === me && <p className="text-sm">This is you. {membership.isOwner ? "An owner can't be given a PIN yet, so you can't unlock a till." : "Only someone above you can change your role or set your PIN."}</p>}
            {person.member && !here && <p className="text-sm">{person.firstName} doesn't work at {store.name}.</p>}
            {here && editable && (
                <>
                    <RoleForm key={here.role} person={person} store={store} role={here.role} roles={rolesToGive(membership, store.uuid, here.role)} />
                    <TillForm key={[here.canAccessPOS, here.canOpenDrawer, here.canCloseDrawer].join()} person={person} store={store} access={here} />
                </>
            )}
            {pay !== undefined && everywhere && store.managed && <PayForm key={pay} person={person} store={store} pay={pay} />}
            {everywhere && here && (
                <div className="flex flex-wrap gap-3">
                    <PinDialog person={person} store={store} />
                    {store.role === "ADMIN" && <EndDialog person={person} store={store} onEnded={onEnded} />}
                </div>
            )}
        </div>
    );
}

const section = "grid justify-items-start gap-3 rounded-lg border bg-card p-4";

function RoleForm({ person, store, role, roles }: { person: Profile; store: Store; role: string; roles: string[] }) {
    const setRole = useSetStoreRole(person.uuid, store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [next, setNext] = useState(role);
    const chosen = z.enum(StoreRole).safeParse(next);
    return (
        <section aria-label="Role" className={section}>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Select label={`Role at ${store.name}`} value={next} onChange={(event) => setNext(event.target.value)} options={roleOptions(roles)} />
            <p className="text-sm text-muted-foreground">A new role also sets the cash drawer boxes below to what is usual for it.</p>
            <Button disabled={blocked || next === role || !chosen.success} onClick={() => void submit(async () => { if (chosen.success) await setRole.mutateAsync({ role: chosen.data }); })}>Change role</Button>
        </section>
    );
}

const TILL = { canAccessPOS: "Can use the till", canOpenDrawer: "Can open a cash drawer", canCloseDrawer: "Can close and count a cash drawer" };

function TillForm({ person, store, access }: { person: Profile; store: Store; access: Profile["stores"][number] }) {
    const update = useUpdateStaff(person.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { isDirty } } = useForm({
        defaultValues: { canAccessPOS: access.canAccessPOS, canOpenDrawer: access.canOpenDrawer, canCloseDrawer: access.canCloseDrawer },
    });
    return (
        <form aria-label="Till and cash drawer" className={section} onSubmit={handleSubmit((flags) => submit(() => update.mutateAsync({ storeUuid: store.uuid, ...flags })))}>
            <FormError error={error} secondsLeft={secondsLeft} />
            <p className="text-sm font-medium">At {store.name}</p>
            {(["canAccessPOS", "canOpenDrawer", "canCloseDrawer"] as const).map((flag) => (
                <label key={flag} className="flex items-center gap-2 text-sm"><input type="checkbox" {...register(flag)} /> {TILL[flag]}</label>
            ))}
            <Button type="submit" disabled={blocked || !isDirty}>Save till access</Button>
        </form>
    );
}

function PayForm({ person, store, pay }: { person: Profile; store: Store; pay: number | null }) {
    const update = useUpdateStaff(person.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({ pay: payField.refine((text) => text !== "", "Enter an amount, like 12.50") })),
        defaultValues: { pay: pay === null ? "" : `${Math.floor(pay / 100)}.${String(pay % 100).padStart(2, "0")}` },
    });
    return (
        <form noValidate aria-label="Pay" className={section} onSubmit={handleSubmit((values) => submit(() => update.mutateAsync({ storeUuid: store.uuid, payRate: parseMoneyInput(values.pay) ?? undefined })))}>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Field label="Pay per hour (USD)" inputMode="decimal" hint="Counts from the next time they clock in" error={errors.pay?.message} {...register("pay")} />
            <Button type="submit" disabled={blocked}>Save pay</Button>
        </form>
    );
}

function PinDialog({ person, store }: { person: Profile; store: Store }) {
    const [open, setOpen] = useState(false);
    const name = person.hasPin ? "Reset PIN" : "Set PIN";
    return (
        <Dialog trigger={`${name}…`} title={`${name} for ${person.firstName} ${person.lastName}`} open={open} onOpenChange={setOpen}>
            <PinForm person={person} store={store} />
        </Dialog>
    );
}

function PinForm({ person, store }: { person: Profile; store: Store }) {
    const setPin = useSetPin(person.uuid);
    const [hadPin] = useState(person.hasPin);
    const [done, setDone] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({
        resolver: zodResolver(z.object(pinForm).refine(samePin, notSame)),
        defaultValues: { pin: "", pinAgain: "" },
    });
    if (done) return <p role="status">{person.firstName} can unlock the till with the new PIN.</p>;
    const save = handleSubmit(({ pin }) => {
        reset();
        return submit(async () => {
            await setPin({ storeUuid: store.uuid, newPin: pin });
            setDone(true);
        });
    });
    return (
        <form noValidate onSubmit={save} className="grid gap-4">
            <FormError error={error} secondsLeft={secondsLeft} />
            {hadPin && <p className="text-sm">The old PIN stops working, and any till they have unlocked now is locked.</p>}
            <PinFields pin={register("pin")} pinAgain={register("pinAgain")} errors={errors} />
            <Button type="submit" disabled={blocked}>Save PIN</Button>
        </form>
    );
}

const plain = (name: string) => name.trim().replace(/\s+/g, " ").toLowerCase();
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

type Ended = { userUuid: string; name: string; timeEntriesClosed: number; drawersClosed: number; shiftsCancelled: number };

const EndResult = ({ name, timeEntriesClosed, drawersClosed, shiftsCancelled }: Ended) => (
    <div role="status" className="grid gap-2 text-sm">
        <p>{name} no longer works for this business.</p>
        <p>{timeEntriesClosed > 0 && "They were clocked out. "}{count(shiftsCancelled, "future shift was", "future shifts were")} cancelled.</p>
        {drawersClosed > 0 && <p><strong>{count(drawersClosed, "cash drawer was", "cash drawers were")} closed without a count. Count the cash now.</strong></p>}
    </div>
);

function EndDialog({ person, store, onEnded }: { person: Profile; store: Store; onEnded: (ended: Ended) => void }) {
    const [open, setOpen] = useState(false);
    const [typed, setTyped] = useState("");
    const [reason, setReason] = useState("");
    const terminate = useTerminate(person.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const name = `${person.firstName} ${person.lastName}`;
    const change = (next: boolean) => {
        setOpen(next);
        setTyped("");
    };
    return (
        <Dialog trigger="End employment…" title={`End ${name}'s employment`} open={open} onOpenChange={change}>
            <form noValidate className="grid gap-4 text-sm" onSubmit={(event) => { event.preventDefault(); void submit(async () => onEnded({ userUuid: person.uuid, name, ...await terminate.mutateAsync({ storeUuid: store.uuid, reason: reason.trim() || undefined }) })); }}>
                <FormError error={error} secondsLeft={secondsLeft} />
                <p>This happens at once, at every store of this business:</p>
                <ul className="list-disc pl-5">
                    <li>They are signed out on every device and every till.</li>
                    <li>If they are clocked in, they are clocked out now.</li>
                    <li>A cash drawer they have open is closed without a count.</li>
                    <li>Their shifts that haven't started yet are cancelled.</li>
                </ul>
                <p>Their hours and sales are kept. There is no undo: to work here again they need a new invitation.</p>
                <Field label="Reason (optional)" maxLength={400} value={reason} onChange={(event) => setReason(event.target.value)} />
                <Field label={`Type ${name} to confirm`} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
                <Button type="submit" disabled={blocked || plain(typed) !== plain(name)}>End employment now</Button>
            </form>
        </Dialog>
    );
}
