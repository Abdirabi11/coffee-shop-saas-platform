import { useState } from "react";
import { formatMoney, schemas } from "@coffee-shop/api-client";
import { usePlatformTenant, usePlatformTenantHealth, usePlatformTenants, useReactivateTenant, useSuspendTenant } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useParams, useSearchParams } from "react-router";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { cell, day, Pages, Search } from "./list-parts";

const STATUSES = [["all", "All"], ["ACTIVE", "Active"], ["SUSPENDED", "Suspended"]] as const;
const WORDS: Record<string, string> = { ACTIVE: "Active", SUSPENDED: "Suspended", TRIALING: "On a trial", PAST_DUE: "Past due", CANCELLED: "Cancelled", EXPIRED: "Expired" };
const words = (status: string) => WORDS[status] ?? status;
const LIMITS: Record<string, string> = { maxStores: "Stores", maxStaff: "Staff", maxProducts: "Products" };

export function TenantsPage() {
    const [params, setParams] = useSearchParams();
    const search = params.get("search") ?? "", offset = Math.max(0, Math.trunc(Number(params.get("from")) || 0));
    const status = (["ACTIVE", "SUSPENDED"] as const).find((value) => value === params.get("status"));
    // Anything but moving on starts at the first page again
    const set = (next: Record<string, string>) => setParams(Object.entries({ search, status: status ?? "", ...next }).filter(([, value]) => value && value !== "all"));
    const tenants = usePlatformTenants({ offset, ...(search && { search }), ...(status && { status }) });
    return (
        <Content title="Businesses">
            <QueryView query={usePlatformTenantHealth()}>
                {({ trialing, pastDue }) => <p className="text-sm text-muted-foreground">{trialing.toLocaleString()} on a trial, {pastDue.toLocaleString()} past due. A business that is past due can go on working.</p>}
            </QueryView>
            <div className="flex flex-wrap items-start gap-4">
                <Search key={search} label="Find a business" hint="Name, short name, email, or the owner's email or phone" value={search} onSearch={(value) => set({ search: value })} />
                <Select label="Status" options={STATUSES} value={status ?? "all"} onChange={(event) => set({ status: event.target.value })} />
            </div>
            <QueryView query={tenants}>
                {({ tenants: rows, pagination }) => rows.length === 0 ? <p>{offset > 0 ? "There are no more." : "No business matches."}</p> : (
                    <>
                        <div className="overflow-x-auto rounded-lg border bg-card">
                            <table className="w-full text-sm">
                                <thead><tr>{["Business", "Status", "Owner", "Plan", "Stores", "Since"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                                <tbody>{rows.map((row) => <Row key={row.uuid} tenant={row} />)}</tbody>
                            </table>
                        </div>
                        <Pages {...pagination} offset={offset} onMove={(from) => set({ from: String(from || "") })} />
                    </>
                )}
            </QueryView>
        </Content>
    );
}

function Row({ tenant: { uuid, name, slug, status, suspendedReason, owner, subscription, storesCount, createdAt } }: { tenant: schemas.PlatformTenantRow }) {
    return (
        <tr>
            <th scope="row" className={`${cell} font-normal`}><Link to={`/platform/businesses/${uuid}`} className="underline">{name}</Link><br /><span className="text-muted-foreground">{slug}</span></th>
            <td className={`${cell} ${status === "ACTIVE" ? "" : "font-semibold"}`}>{words(status)}{suspendedReason && <span className="block font-normal text-muted-foreground">{suspendedReason}</span>}</td>
            <td className={cell}>{owner.firstName} {owner.lastName}<br /><span className="text-muted-foreground">{owner.email ?? owner.phoneNumber}</span></td>
            <td className={cell}>{subscription ? <>{subscription.plan.name}<br /><span className="text-muted-foreground">{words(subscription.status)}</span></> : "None"}</td>
            <td className={`${cell} tabular-nums`}>{storesCount}</td>
            <td className={cell}>{day(createdAt)}</td>
        </tr>
    );
}

export function TenantPage() {
    const { tenantUuid = "" } = useParams();
    return (
        <Content key={tenantUuid} title="Business">
            <Link to="/platform/businesses" className="text-sm underline">All businesses</Link>
            <QueryView query={usePlatformTenant(tenantUuid)}>{(tenant) => <Details tenant={tenant} />}</QueryView>
        </Content>
    );
}

function Details({ tenant }: { tenant: schemas.PlatformTenant }) {
    const { name, slug, email, phone, status, createdAt, suspendedAt, suspendedReason, owner, stores, subscription, usage } = tenant;
    const facts: Array<[name: string, value: string]> = [
        ["Short name", slug], ["Email", email], ["Phone", phone ?? "–"], ["Since", day(createdAt)],
        ["Owner", [`${owner.firstName} ${owner.lastName}`, owner.email, owner.phoneNumber].filter(Boolean).join(", ")],
    ];
    return (
        <>
            <h2 className="text-lg font-semibold">{name}</h2>
            <section aria-label="Status" className="grid justify-items-start gap-3">
                <p><strong>{words(status)}</strong>{suspendedAt && ` since ${day(suspendedAt)}`}{suspendedReason && `: ${suspendedReason}`}</p>
                <div className="flex flex-wrap gap-3">
                    <Button asChild variant="outline"><Link to={`/view-business/${tenant.uuid}`}>View as this business</Link></Button>
                    {status === "SUSPENDED" ? <Reactivate tenant={tenant} /> : status === "ACTIVE" && <Suspend tenant={tenant} />}
                </div>
            </section>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
                {facts.map(([fact, value]) => <div key={fact} className="contents"><dt className="text-muted-foreground">{fact}</dt><dd className="min-w-0 break-words">{value}</dd></div>)}
            </dl>
            <section aria-label="Plan" className="grid gap-2 text-sm">
                <h2 className="text-base font-medium">Plan</h2>
                {subscription ? (
                    <p>
                        {subscription.plan.name}, version {subscription.planVersion}. {words(subscription.status)}{subscription.trialEnd && subscription.status === "TRIALING" && ` until ${day(subscription.trialEnd)}`}. Its price is {formatMoney(subscription.currentPeriodAmount, subscription.currency)} ({subscription.interval.toLowerCase()}), which the platform doesn't charge yet.
                    </p>
                ) : <p>None, so nothing can be added to this business.</p>}
                <ul>
                    {usage.map(({ key, used, limit }) => (
                        <li key={key} className={limit !== null && used >= limit ? "font-semibold" : ""}>
                            {LIMITS[key] ?? key}: {used.toLocaleString()}{limit === null ? "" : ` of ${limit.toLocaleString()}`}{limit !== null && used >= limit && ", no room for more"}
                        </li>
                    ))}
                </ul>
            </section>
            <section aria-label="Stores" className="grid gap-2 text-sm">
                <h2 className="text-base font-medium">Stores</h2>
                {stores.length === 0 ? <p>None yet.</p> : <ul>{stores.map((store) => <li key={store.uuid}>{store.name}, {store.city} ({store.timezone}){store.status !== "ACTIVE" && ", closed for business"}</li>)}</ul>}
            </section>
        </>
    );
}

type Target = { tenant: schemas.PlatformTenant };
// The short name typed out, so that it can't be done to the wrong business
const slugIs = (slug: string) => z.string().trim().refine((typed) => typed === slug, `Type ${slug} to confirm`);

function Suspend({ tenant: { uuid, name, slug } }: Target) {
    const [open, setOpen] = useState(false);
    const suspend = useSuspendTenant(uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(schemas.reasonBody.extend({ slug: slugIs(slug) })), defaultValues: { reason: "", slug: "" } });
    const save = handleSubmit(({ reason }) => submit(() => suspend.mutateAsync({ reason })));
    return (
        <Dialog trigger="Suspend…" title={`Suspend ${name}?`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">Its owner and staff are locked out from their next click on, tills included. Nothing is deleted, and you can reactivate it at any time.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Why" hint="Kept with the business for other platform admins. The business isn't told." error={errors.reason?.message} {...register("reason")} />
                <Field label={`Type ${slug} to confirm`} autoComplete="off" autoCapitalize="none" error={errors.slug?.message} {...register("slug")} />
                <Button type="submit" disabled={blocked}>Suspend this business</Button>
            </form>
        </Dialog>
    );
}

function Reactivate({ tenant: { uuid, name, slug } }: Target) {
    const [open, setOpen] = useState(false);
    const reactivate = useReactivateTenant(uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(z.object({ slug: slugIs(slug) })), defaultValues: { slug: "" } });
    const save = handleSubmit(() => submit(() => reactivate.mutateAsync()));
    return (
        <Dialog trigger="Reactivate…" title={`Reactivate ${name}?`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">Its owner and staff can work again at once.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label={`Type ${slug} to confirm`} autoComplete="off" autoCapitalize="none" error={errors.slug?.message} {...register("slug")} />
                <Button type="submit" disabled={blocked}>Reactivate this business</Button>
            </form>
        </Dialog>
    );
}
