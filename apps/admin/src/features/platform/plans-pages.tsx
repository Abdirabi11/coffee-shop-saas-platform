import { type ReactNode, useState } from "react";
import { formatMoney, parseMoneyInput, schemas } from "@coffee-shop/api-client";
import { useAddPlanPrice, useCreatePlan, useCreatePlanVersion, usePlatformPlans, useSetPlanActive, useSetPlanLimit, useSetPlanVisibility } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { z } from "zod";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { cell, day } from "./list-parts";

type Plan = schemas.PlatformPlan;
type Of = { plan: Plan };
type Interval = (typeof schemas.PRICE_INTERVALS)[number];

const TIERS: Record<string, string> = { FREE: "Free", STARTER: "Starter", STANDARD: "Standard", PROFESSIONAL: "Professional", PREMIUM: "Premium", ENTERPRISE: "Enterprise", CUSTOM: "Custom" };
const INTERVALS: Record<string, string> = { MONTHLY: "a month", QUARTERLY: "a quarter", YEARLY: "a year" };
const LIMITS = { maxStores: "Stores", maxStaff: "Staff", maxProducts: "Products" } as const;
const SHOW = [["active", "In use"], ["disabled", "Disabled"], ["all", "All"]] as const;

const stateOf = ({ isActive, isPublic }: Plan) => (!isActive ? "Disabled" : isPublic ? "Offered at sign-up" : "Not offered");
const pricesOf = ({ prices }: Plan) => prices.filter(({ isActive }) => isActive);
const priceText = ({ amount, currency, interval }: Plan["prices"][number]) => `${formatMoney(amount, currency)} ${INTERVALS[interval] ?? interval.toLowerCase()}`;
const monthlyOf = (plan: Plan) => pricesOf(plan).find(({ interval, intervalCount }) => interval === "MONTHLY" && intervalCount === 1);
const quotaOf = ({ quotas }: Plan, key: string) => quotas.find(({ quotaKey }) => quotaKey === key);
// Only these hold anyone back
const limitOf = (plan: Plan, key: string) => { const quota = quotaOf(plan, key); return quota?.enforced && quota.limitType === "HARD" ? quota.limit : undefined; };
const businesses = (count: number) => `${count.toLocaleString()} ${count === 1 ? "business" : "businesses"}`;

const Terms = () => (
    <p className="max-w-prose text-sm text-muted-foreground">
        A business keeps the price and the version it subscribed with. Limits are different: a change applies at once to every business on the plan. The platform doesn't charge for plans yet, so a price is only what was agreed.
    </p>
);

export function PlansPage() {
    const [params, setParams] = useSearchParams();
    const [show] = SHOW.find(([value]) => value === params.get("show")) ?? SHOW[0];
    return (
        <Content title="Plans">
            <Terms />
            <div className="flex flex-wrap items-end gap-4">
                <Select label="Show" options={SHOW} value={show} onChange={(event) => setParams({ show: event.target.value })} />
                <NewPlan />
            </div>
            <QueryView query={usePlatformPlans()}>
                {(all) => {
                    const plans = all.filter(({ isActive }) => show === "all" || isActive === (show === "active"));
                    return plans.length === 0 ? <p>None.</p> : (
                        <div className="overflow-x-auto rounded-lg border bg-card">
                            <table className="w-full text-sm">
                                <thead><tr>{["Plan", "State", "Prices", "On it now"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                                <tbody>
                                    {plans.map((plan) => (
                                        <tr key={plan.uuid}>
                                            <th scope="row" className={`${cell} font-normal`}><Link to={`/platform/plans/${plan.uuid}`} className="underline">{plan.name}</Link><br /><span className="text-muted-foreground">{TIERS[plan.tier] ?? plan.tier}</span></th>
                                            <td className={cell}>{stateOf(plan)}</td>
                                            <td className={cell}>{pricesOf(plan).length === 0 ? "None" : pricesOf(plan).map((price) => <span key={price.uuid} className="block">{priceText(price)}</span>)}</td>
                                            <td className={cell}>{businesses(plan.subscribers)}</td>
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    );
                }}
            </QueryView>
        </Content>
    );
}

const wholeBetween = (least: number, most: number, message: string) => z.string().trim().refine((text) => /^\d+$/.test(text) && Number(text) >= least && Number(text) <= most, message);

function NewPlan() {
    const navigate = useNavigate();
    const create = useCreatePlan();
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const [open, setOpen] = useState(false);
    const { register, handleSubmit, reset, formState: { errors } } = useForm({
        resolver: zodResolver(schemas.createPlanBody.pick({ name: true, tier: true }).extend({ description: z.string().trim().max(500, "Use at most 500 characters"), trialDays: wholeBetween(1, 90, "1 to 90 days") })),
        defaultValues: { name: "", tier: "STARTER" as const, description: "", trialDays: "14" },
    });
    const save = handleSubmit(({ description, trialDays, ...body }) => submit(async () => {
        const { uuid } = await create.mutateAsync({ ...body, ...(description && { description }), trialDays: Number(trialDays) });
        void navigate(`/platform/plans/${uuid}`);
    }));
    return (
        <Dialog trigger="New plan…" title="New plan" open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">Nobody sees it yet. Give it a monthly price, its limits and a version next, then offer it.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Name" autoComplete="off" error={errors.name?.message} {...register("name")} />
                <Field label="Description (optional)" hint="Shown to owners who choose a plan" autoComplete="off" error={errors.description?.message} {...register("description")} />
                <Select label="Tier" options={schemas.PLAN_TIERS.map((tier) => [tier, TIERS[tier] ?? tier] as const)} {...register("tier")} />
                <Field label="Days of a trial" hint="For those who start with one. Signing up here doesn't yet." inputMode="numeric" error={errors.trialDays?.message} {...register("trialDays")} />
                <Button type="submit" disabled={blocked}>Create the plan</Button>
            </form>
        </Dialog>
    );
}

export function PlanPage() {
    const { planUuid = "" } = useParams();
    return (
        <Content key={planUuid} title="Plan">
            <Link to="/platform/plans" className="text-sm underline">All plans</Link>
            <QueryView query={usePlatformPlans()}>
                {(plans) => { const plan = plans.find(({ uuid }) => uuid === planUuid); return plan ? <Details plan={plan} /> : <p>This plan isn't there.</p>; }}
            </QueryView>
        </Content>
    );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title} className="grid justify-items-start gap-3 text-sm">
        <h2 className="text-base font-medium">{title}</h2>
        {children}
    </section>
);

function Details({ plan }: Of) {
    const prices = pricesOf(plan), [first, ...rest] = schemas.PRICE_INTERVALS.filter((interval) => !prices.some((price) => price.interval === interval));
    return (
        <>
            <div className="grid gap-1">
                <h2 className="text-lg font-semibold">{plan.name}</h2>
                <p className="text-sm text-muted-foreground">{TIERS[plan.tier] ?? plan.tier}. {businesses(plan.subscribers)} on it now.</p>
                {plan.description && <p className="max-w-prose text-sm">{plan.description}</p>}
            </div>
            <Terms />
            <State plan={plan} />
            <Section title="Prices">
                {prices.length === 0 ? <p>None yet.</p> : <ul>{prices.map((price) => <li key={price.uuid}>{priceText(price)}</li>)}</ul>}
                <p className="max-w-prose text-muted-foreground">Signing up always takes the monthly price. A price can't be changed or removed once it is added: make a new plan for that, and disable this one.</p>
                {first && <AddPrice key={first + rest.join()} plan={plan} intervals={[first, ...rest]} />}
            </Section>
            <Section title="Limits">
                <ul className="grid gap-2">
                    {schemas.PLAN_LIMITS.map((key) => (
                        <li key={key} className="flex flex-wrap items-center gap-3">{LIMITS[key]}: {limitOf(plan, key)?.toLocaleString() ?? "no limit"} <SetLimit key={limitOf(plan, key)} plan={plan} limitKey={key} /></li>
                    ))}
                </ul>
            </Section>
            <Section title="Versions">
                {plan.versions.length === 0 ? <p>None yet. Nobody can subscribe without one.</p> : (
                    <ul className="grid gap-1">{plan.versions.map(({ uuid, version, isActive, changeDescription, createdAt }) => <li key={uuid}>Version {version}, {day(createdAt)}{isActive && <strong>, for new subscribers</strong>}{changeDescription && `: ${changeDescription}`}</li>)}</ul>
                )}
                <NewVersion plan={plan} />
            </Section>
        </>
    );
}

function State({ plan }: Of) {
    const { uuid, name, isActive, isPublic, versions, subscribers } = plan;
    const offer = useSetPlanVisibility(uuid), activate = useSetPlanActive(uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const disabling = useSubmit();
    const [open, setOpen] = useState(false);
    const needs = [!monthlyOf(plan) && "a monthly price", !versions.some((version) => version.isActive) && "a version"].filter(Boolean);
    return (
        <Section title="State">
            <p><strong>{stateOf(plan)}</strong>{isActive && !isPublic && (needs.length > 0 ? `. It needs ${needs.join(" and ")} before it can be offered.` : ". Nobody can choose it when they sign up.")}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <div className="flex flex-wrap gap-3">
                {!isActive ? <Button variant="outline" disabled={blocked} onClick={() => void submit(() => activate.mutateAsync(true))}>{isPublic ? "Enable, and offer it again" : "Enable"}</Button> : (
                    <>
                        {isPublic
                            ? <Button variant="outline" disabled={blocked} onClick={() => void submit(() => offer.mutateAsync(false))}>Stop offering it</Button>
                            : <Button disabled={blocked || needs.length > 0} onClick={() => void submit(() => offer.mutateAsync(true))}>Offer it at sign-up</Button>}
                        <Dialog trigger="Disable…" title={`Disable ${name}?`} open={open} locked={disabling.blocked} onOpenChange={(next) => { setOpen(next); disabling.clear(); }}>
                            <p className="text-sm">No business can subscribe or change to it any more. {subscribers > 0 ? `The ${businesses(subscribers)} on it now ${subscribers === 1 ? "stays" : "stay"} on it, with the same price and limits.` : "No business is on it now."} You can enable it again.</p>
                            <FormError error={disabling.error} secondsLeft={disabling.secondsLeft} />
                            <Button disabled={disabling.blocked} onClick={() => void disabling.submit(() => activate.mutateAsync(false))}>Disable this plan</Button>
                        </Dialog>
                    </>
                )}
            </div>
        </Section>
    );
}

function AddPrice({ plan, intervals }: Of & { intervals: [Interval, ...Interval[]] }) {
    const add = useAddPlanPrice(plan.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const [open, setOpen] = useState(false);
    const { register, handleSubmit, reset, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({ interval: z.enum(schemas.PRICE_INTERVALS), amount: z.string().refine((text) => (parseMoneyInput(text) ?? 0) > 0, "Enter a price above 0, like 19.00") })),
        defaultValues: { interval: intervals[0], amount: "" },
    });
    const save = handleSubmit(({ interval, amount }) => submit(async () => {
        await add.mutateAsync({ interval, amount: parseMoneyInput(amount) ?? 0, currency: "USD" });
        setOpen(false);
    }));
    return (
        <Dialog trigger="Add a price…" title={`Add a price to ${plan.name}`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">Check it well: it can't be changed or removed afterwards.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Select label="For" options={intervals.map((interval) => [interval, INTERVALS[interval] ?? interval] as const)} {...register("interval")} />
                <Field label="Price (USD)" inputMode="decimal" autoComplete="off" error={errors.amount?.message} {...register("amount")} />
                <Button type="submit" disabled={blocked}>Add the price</Button>
            </form>
        </Dialog>
    );
}

function SetLimit({ plan, limitKey }: Of & { limitKey: schemas.PlanLimit }) {
    const set = useSetPlanLimit(plan.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const [open, setOpen] = useState(false);
    const current = limitOf(plan, limitKey), name = LIMITS[limitKey];
    const { register, handleSubmit, reset, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({ limit: wholeBetween(1, 2_147_483_647, "Enter a whole number from 1") })), defaultValues: { limit: String(current ?? "") },
    });
    // One that holds nobody back can only be given a number here, which it wouldn't keep to
    if (quotaOf(plan, limitKey) && current === undefined) return <span className="text-muted-foreground">(set to one that isn't enforced)</span>;
    const save = handleSubmit(({ limit }) => submit(async () => {
        await set.mutateAsync({ key: limitKey, name, limit: Number(limit), exists: current !== undefined });
        setOpen(false);
    }));
    return (
        <Dialog trigger={current === undefined ? "Set a limit…" : "Change…"} label={`${name}: ${current === undefined ? "set a limit" : "change the limit"}`} triggerClass="h-8 px-3" title={`${name} on ${plan.name}`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">{plan.subscribers > 0 ? <strong>This applies at once to {businesses(plan.subscribers)}.</strong> : "No business is on this plan yet."} One that has more already keeps it all, but can't add any.{current === undefined && " A limit can be changed later, but not taken off."}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="At most" inputMode="numeric" autoComplete="off" error={errors.limit?.message} {...register("limit")} />
                <Button type="submit" disabled={blocked}>Save the limit</Button>
            </form>
        </Dialog>
    );
}

// Keeps a record of the terms as they are now
function NewVersion({ plan }: Of) {
    const create = useCreatePlanVersion(plan.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const [open, setOpen] = useState(false);
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(schemas.createVersionBody.pick({ changeDescription: true })), defaultValues: { changeDescription: "" } });
    const monthly = monthlyOf(plan);
    const limits = Object.fromEntries(schemas.PLAN_LIMITS.flatMap((key) => { const limit = limitOf(plan, key); return limit === undefined ? [] : [[key, limit]]; }));
    const save = handleSubmit(({ changeDescription }) => submit(async () => {
        await create.mutateAsync({ changeDescription, priceMonthly: monthly?.amount ?? 0, features: plan.versions[0]?.features ?? {}, quotas: limits });
        setOpen(false);
    }));
    if (!monthly) return <p className="text-muted-foreground">Add a monthly price first: a version records it.</p>;
    return (
        <Dialog trigger="New version…" title={`New version of ${plan.name}`} open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">It records the monthly price and the limits as they are now, for whoever subscribes from now on. {plan.subscribers > 0 && "Businesses on the plan now stay on their version."}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="What changed" hint="For other platform admins" autoComplete="off" error={errors.changeDescription?.message} {...register("changeDescription")} />
                <Button type="submit" disabled={blocked}>Create the version</Button>
            </form>
        </Dialog>
    );
}
