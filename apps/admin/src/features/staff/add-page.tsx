import { type ReactNode, useState } from "react";
import { parseMoneyInput, schemas } from "@coffee-shop/api-client";
import { useCreateStaff, useInvitations, useInvite } from "@coffee-shop/api-client/react";
import { StoreRole } from "@coffee-shop/shared-types";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { Link } from "react-router";
import { z } from "zod";
import { isBusinessAdmin } from "@/app/access";
import { useReadOnly } from "@/app/session";
import { useMembership } from "@/app/shell";
import { StoreContent } from "@/app/store-page";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { NoAccess } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { newPhoneField } from "@/features/auth/identifier";
import { useSubmit } from "@/lib/use-submit";
import { ABOUT_THEM, roleOptions } from "./labels";
import { notSame, PinFields, pinForm, samePin } from "./pin-fields";
import { rolesToGive } from "./ranks";

type Membership = schemas.Membership;
type Stores = Membership["stores"];

export function AddStaffPage() {
    const membership = useMembership();
    return (
        <StoreContent title="Add someone" managersOnly>
            {(store) => membership && <AddSomeone membership={membership} stores={[store]} back={`/s/${store.uuid}/staff`} />}
        </StoreContent>
    );
}

export function AddStaffAnywherePage() {
    const membership = useMembership();
    return (
        <Content title="Add someone">
            {membership && isBusinessAdmin(membership) ? <AddSomeone membership={membership} stores={membership.stores} back="/staff" /> : <NoAccess />}
        </Content>
    );
}

function AddSomeone({ membership, stores, back }: { membership: Membership; stores: Stores; back: string }) {
    const readOnly = useReadOnly();
    const invites = isBusinessAdmin(membership);
    const [way, setWay] = useState<"invite" | "create">(invites ? "invite" : "create");
    const [done, setDone] = useState<ReactNode>();
    if (readOnly) return <p>You're only viewing this business, so you can't add anyone. <Link to={back} className="underline">Back to staff</Link></p>;
    if (done) {
        return (
            <div className="grid justify-items-start gap-4">
                <div role="status" className="grid gap-2">{done}</div>
                <Button onClick={() => setDone(undefined)}>Add someone else</Button>
                <Link to={back} className="underline">Back to staff</Link>
            </div>
        );
    }
    const Form = way === "invite" ? InviteForm : CreateForm;
    return (
        <div className="grid max-w-lg gap-5">
            {invites && (
                <fieldset className="grid gap-3">
                    <legend className="mb-2 font-medium">How do they join?</legend>
                    <Way checked={way === "invite"} onChoose={() => setWay("invite")} title="Invite by email">
                        They get a link, and choose their own password. For anyone who needs this website, like managers. For the till they need a PIN as well, which you set once they have joined.
                    </Way>
                    <Way checked={way === "create"} onChoose={() => setWay("create")} title="Add with a PIN">
                        They can use the till at once. They have no password, so they can't sign in to this website.
                    </Way>
                </fieldset>
            )}
            {!invites && <p>They can use the till at once with the PIN you choose. They can't sign in to this website: for that, the owner or a business admin has to invite them by email.</p>}
            <Form membership={membership} stores={stores} onDone={setDone} />
            <Link to={back} className="underline">Back to staff</Link>
        </div>
    );
}

const Way = ({ checked, onChoose, title, children }: { checked: boolean; onChoose: () => void; title: string; children: string }) => (
    <label className="flex gap-3 rounded-lg border bg-card p-4 text-sm">
        <input type="radio" name="way" checked={checked} onChange={onChoose} />
        <span><strong>{title}</strong><br />{children}</span>
    </label>
);

type FormProps = { membership: Membership; stores: Stores; onDone: (message: ReactNode) => void };

// A role has to be one the person may give at every one of the stores
const rolesAtAll = (membership: Membership, stores: Stores) =>
    rolesToGive(membership, stores[0]?.uuid ?? "").filter((role) => stores.every(({ uuid }) => rolesToGive(membership, uuid).includes(role)));

function StoreBoxes({ stores, chosen, onChange, error }: { stores: Stores; chosen: string[]; onChange: (chosen: string[]) => void; error?: string }) {
    if (stores.length === 1) return <p className="text-sm">At {stores[0]!.name}</p>;
    return (
        <fieldset className="grid gap-2 text-sm" aria-describedby={error && "stores-error"}>
            <legend className="mb-1 font-medium">Stores</legend>
            {stores.map(({ uuid, name }) => (
                <label key={uuid} className="flex items-center gap-2">
                    <input type="checkbox" checked={chosen.includes(uuid)} onChange={(event) => onChange(event.target.checked ? [...chosen, uuid] : chosen.filter((id) => id !== uuid))} /> {name}
                </label>
            ))}
            {error && <p id="stores-error" role="alert" className="text-destructive">{error}</p>}
        </fieldset>
    );
}

const storesField = z.array(z.string()).min(1, "Choose at least one store");
const onlyStore = (stores: Stores) => (stores.length === 1 ? [stores[0]!.uuid] : []);

function InviteForm({ membership, stores, onDone }: FormProps) {
    const invite = useInvite();
    const waiting = useInvitations();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, control, handleSubmit, setValue, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({
            email: z.string().trim().pipe(z.email("That doesn't look like an email address")),
            // BUSINESS: an admin of everything, without a store role
            role: z.enum({ ...StoreRole, BUSINESS: "BUSINESS" }),
            storeUuids: z.array(z.string()),
        }).refine(({ role, storeUuids }) => role === "BUSINESS" || storeUuids.length > 0, { path: ["storeUuids"], message: "Choose at least one store" })),
        defaultValues: { email: "", role: "CASHIER" as const, storeUuids: onlyStore(stores) },
    });
    const [role, chosen] = useWatch({ control, name: ["role", "storeUuids"] });
    const everywhere = (role as string) === "BUSINESS";
    const send = handleSubmit(({ email, role, storeUuids }) => submit(async () => {
        try {
            await invite.mutateAsync(role === "BUSINESS" ? { email, role: "TENANT_ADMIN" } : { email, role: "STAFF", storeUuids, storeRole: role });
        } catch (failure) {
            // The server keeps the invitation even when it can't email it
            await waiting.refetch();
            throw failure;
        }
        onDone(<><p>Invitation sent to {email}.</p><p>The link works for 7 days. {role !== "BUSINESS" && "Once they have joined, they are listed with “Needs PIN”: open their page to set one before they use the till."}</p></>);
    }));
    return (
        <form noValidate onSubmit={send} className="grid gap-4" aria-label="Invite by email">
            <FormError error={error} secondsLeft={secondsLeft} messages={ABOUT_THEM} />
            <Field label="Email" type="email" autoComplete="off" error={errors.email?.message} {...register("email")} />
            {/* Below your own only, so for the owner alone */}
            <Select label="Role" options={[...roleOptions(rolesAtAll(membership, stores)), ...(membership.isOwner ? [["BUSINESS", "Business admin, at every store"] as const] : [])]} {...register("role")} />
            {!everywhere && <StoreBoxes stores={stores} chosen={chosen} onChange={(next) => setValue("storeUuids", next)} error={errors.storeUuids?.message} />}
            <div><Button type="submit" disabled={blocked}>Send invitation</Button></div>
        </form>
    );
}

// Blank for none; parsed when sent
export const payField = z.string().trim().refine((text) => text === "" || parseMoneyInput(text) !== null, "Enter an amount, like 12.50");

const createForm = z.object({
    firstName: z.string().trim().min(1, "Enter their first name").max(100),
    lastName: z.string().trim().min(1, "Enter their last name").max(100),
    phoneNumber: newPhoneField,
    role: z.enum(StoreRole),
    storeUuids: storesField,
    pay: payField,
    ...pinForm,
}).refine(samePin, notSame);

function CreateForm({ membership, stores, onDone }: FormProps) {
    const create = useCreateStaff();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, control, handleSubmit, setValue, resetField, formState: { errors } } = useForm({
        resolver: zodResolver(createForm),
        defaultValues: { firstName: "", lastName: "", phoneNumber: "", role: "CASHIER" as const, storeUuids: onlyStore(stores), pay: "", pin: "", pinAgain: "" },
    });
    const chosen = useWatch({ control, name: "storeUuids" });
    const save = handleSubmit(({ firstName, lastName, phoneNumber, role, storeUuids, pay, pin }) => {
        resetField("pin");
        resetField("pinAgain");
        return submit(async () => {
            await create({
                storeUuid: storeUuids[0]!, storeUuids, storeRoles: Object.fromEntries(storeUuids.map((uuid) => [uuid, role])),
                firstName, lastName, phoneNumber, pin, payRate: parseMoneyInput(pay) ?? undefined,
            });
            onDone(<p>{firstName} {lastName} is added, and can use the till with the PIN you chose.</p>);
        });
    });
    return (
        <form noValidate onSubmit={save} className="grid gap-4" aria-label="Add with a PIN">
            <FormError error={error} secondsLeft={secondsLeft} messages={ABOUT_THEM} />
            <Field label="First name" autoComplete="off" error={errors.firstName?.message} {...register("firstName")} />
            <Field label="Last name" autoComplete="off" error={errors.lastName?.message} {...register("lastName")} />
            <Field label="Phone number" type="tel" autoComplete="off" hint="With its country code, like +252 61 234 5678" error={errors.phoneNumber?.message} {...register("phoneNumber")} />
            <Select label="Role" options={roleOptions(rolesAtAll(membership, stores))} {...register("role")} />
            <StoreBoxes stores={stores} chosen={chosen} onChange={(next) => setValue("storeUuids", next)} error={errors.storeUuids?.message} />
            {/* Managers don't get to see pay, so they aren't asked for it */}
            {isBusinessAdmin(membership) && <Field label="Pay per hour (USD)" inputMode="decimal" hint="You can leave this empty" error={errors.pay?.message} {...register("pay")} />}
            <PinFields pin={register("pin")} pinAgain={register("pinAgain")} errors={errors} />
            <div><Button type="submit" disabled={blocked}>Add</Button></div>
        </form>
    );
}
