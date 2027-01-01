import { useEffect, useId, useState } from "react";
import { ApiError, formatMoney, schemas } from "@coffee-shop/api-client";
import { myKeys, tenantKeys, useCreateStore, useCreateTenant, usePlans, useSubscribe, useTenantUuid } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { useAccount } from "@/app/session";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

const isCode = (error: unknown, ...codes: string[]) => error instanceof ApiError && codes.includes(error.code);

const optional = (max: number) => z.string().trim().max(max).transform((text) => text || undefined);
const email = z.string().trim().pipe(z.email("That doesn't look like an email address").max(254));
const businessForm = (emailRequired: boolean) => z.object({
    name: z.string().trim().min(1, "Enter the name of your business").max(120),
    email: emailRequired ? email : z.literal("").transform(() => undefined).or(email),
    phone: optional(40),
    industry: optional(80),
});

export function BusinessStep() {
    const account = useAccount();
    const queries = useQueryClient();
    const create = useCreateTenant(); // loads the account again, which moves on
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(businessForm(!account.email)),
        defaultValues: { name: "", email: account.email ?? "", phone: "", industry: "" },
    });
    const save = handleSubmit((body) => submit(async () => {
        try {
            await create.mutateAsync(body);
        } catch (failure) {
            // Theirs already: made by a double click, or in another tab
            if (!isCode(failure, "TENANT_ALREADY_EXISTS")) throw failure;
            await queries.invalidateQueries({ queryKey: myKeys.account });
            if (queries.getQueryData<schemas.Me>(myKeys.account)?.memberships.length === 0) throw failure;
        }
    }));
    return (
        <>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Business name" autoComplete="organization" error={errors.name?.message} {...register("name")} />
                <Field label="Contact email" type="email" autoComplete="email" error={errors.email?.message} {...register("email")} />
                <Field label="Phone (optional)" type="tel" autoComplete="tel" error={errors.phone?.message} {...register("phone")} />
                <Field label="Industry (optional)" hint="Like coffee shop, bakery or restaurant" error={errors.industry?.message} {...register("industry")} />
                <Button type="submit" disabled={blocked}>Continue</Button>
            </form>
        </>
    );
}

const LIMITS: Record<schemas.PlanLimit, [one: string, many: string]> = {
    maxStores: ["store", "stores"],
    maxStaff: ["staff member", "staff members"],
    maxProducts: ["menu item", "menu items"],
};
const limitText = (key: schemas.PlanLimit, limit: number | undefined) =>
    limit === undefined ? `Any number of ${LIMITS[key][1]}` : `Up to ${limit} ${LIMITS[key][limit === 1 ? 0 : 1]}`;

export function PlanStep() {
    const plans = usePlans();
    const queries = useQueryClient();
    const tenantUuid = useTenantUuid() ?? "";
    const subscribe = useSubscribe();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const choose = (planUuid: string) => submit(async () => {
        try {
            await subscribe.mutateAsync(planUuid);
        } catch (failure) {
            if (!isCode(failure, "SUBSCRIPTION_EXISTS")) throw failure;
            await queries.invalidateQueries({ queryKey: tenantKeys(tenantUuid).subscription });
        }
    });
    return (
        <>
            <p><strong>You won't pay anything now.</strong> We don't ask for a card or take a payment when you choose a plan.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <QueryView query={plans}>
                {(all) => {
                    const offered = all.flatMap(({ monthly, ...plan }) => (monthly ? [{ ...plan, monthly }] : []));
                    if (offered.length === 0) return <p role="status">No plans available. Contact support, and they will set one up for you.</p>;
                    return (
                        <ul className="grid gap-4 sm:grid-cols-2">
                            {offered.map(({ uuid, name, tagline, description, monthly, limits }) => (
                                <li key={uuid} className="grid content-between gap-3 rounded-md border p-4">
                                    <div className="grid gap-2">
                                        <h2 className="font-semibold">{name}</h2>
                                        <p>{monthly.amount === 0 ? "Free" : `${formatMoney(monthly.amount, monthly.currency)} a month`}</p>
                                        {(tagline ?? description) && <p className="text-sm text-muted-foreground">{tagline ?? description}</p>}
                                        <ul className="text-sm">{schemas.PLAN_LIMITS.map((key) => <li key={key}>{limitText(key, limits[key])}</li>)}</ul>
                                    </div>
                                    <Button disabled={blocked} onClick={() => void choose(uuid)}>Choose {name}</Button>
                                </li>
                            ))}
                        </ul>
                    );
                }}
            </QueryView>
        </>
    );
}

const ownZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
// The browser's own may go by a name that isn't on its list
const ZONES = [...new Set([ownZone, "UTC", ...Intl.supportedValuesOf("timeZone")])].sort();

function timeIn(timeZone: string, at: Date): string | undefined {
    try {
        return new Intl.DateTimeFormat(undefined, { timeZone, weekday: "long", hour: "2-digit", minute: "2-digit" }).format(at);
    } catch {
        return undefined;
    }
}
const zone = z.string().trim().refine((value) => ZONES.includes(value), "Choose a time zone from the list");

function useNow() {
    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const timer = setInterval(() => setNow(new Date()), 10_000);
        return () => clearInterval(timer);
    }, []);
    return now;
}

const storeForm = z.object({
    name: z.string().trim().min(1, "Enter the store's name").max(120),
    city: z.string().trim().min(1, "Enter the city").max(120),
    address: optional(300),
    timezone: zone,
});

export function StoreStep({ businessName }: { businessName: string }) {
    const queries = useQueryClient();
    const tenantUuid = useTenantUuid() ?? "";
    const create = useCreateStore();
    const list = useId();
    const now = useNow();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, control, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(storeForm),
        defaultValues: { name: businessName, city: "", address: "", timezone: ownZone },
    });
    const local = timeIn(useWatch({ control, name: "timezone" }).trim(), now);
    const save = handleSubmit((body) => submit(async () => {
        try {
            await create.mutateAsync(body);
        } catch (failure) {
            // The plan's store may be the one this was about to make: see
            // what there is, and say no only if that isn't it
            if (isCode(failure, "PLAN_LIMIT_REACHED")) await queries.invalidateQueries({ queryKey: myKeys.account });
            if (isCode(failure, "NO_ACTIVE_SUBSCRIPTION")) await queries.invalidateQueries({ queryKey: tenantKeys(tenantUuid).subscription });
            throw failure;
        }
    }));
    return (
        <>
            {isCode(error, "PLAN_LIMIT_REACHED")
                ? <p role="alert" className="rounded-md border border-destructive p-3 text-sm text-destructive">Your plan doesn't have room for another store. Contact support to change it.</p>
                : <FormError error={error} secondsLeft={secondsLeft} />}
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Store name" error={errors.name?.message} {...register("name")} />
                <Field label="City" autoComplete="address-level2" error={errors.city?.message} {...register("city")} />
                <Field label="Address (optional)" autoComplete="street-address" error={errors.address?.message} {...register("address")} />
                <Field
                    label="Time zone" list={list} autoComplete="off" spellCheck={false}
                    hint={local ? `It is ${local} there now. Type to search.` : "Type to search, like Mogadishu"}
                    error={errors.timezone?.message} {...register("timezone")}
                />
                <datalist id={list}>{ZONES.map((name) => <option key={name} value={name} />)}</datalist>
                <Button type="submit" disabled={blocked}>Create store</Button>
            </form>
        </>
    );
}
