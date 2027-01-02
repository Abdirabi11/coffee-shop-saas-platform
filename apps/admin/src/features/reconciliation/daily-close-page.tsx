import { useState } from "react";
import { formatInStoreTz, formatMoney, type schemas, storeClock } from "@coffee-shop/api-client";
import { useClosedDay, useClosedDays, useResolveDay, useStore } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { Link, useSearchParams } from "react-router";
import { z } from "zod";
import { useReadOnly } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { type Column, download, fileName, money, text, toCsv } from "@/features/dashboard/csv";
import { addDays } from "@/features/dashboard/range";
import { difference } from "@/features/drawers/words";
import { useSubmit } from "@/lib/use-submit";

const RANGES = [["30", "Last 30 days"], ["90", "Last 90 days"], ["366", "Last year"]] as const;
const named = (date: string) => formatInStoreTz(`${date}T00:00:00Z`, "UTC", { weekday: "short", day: "numeric", month: "short", year: "numeric" });

const unresolved = ({ hasVariance, status }: Pick<schemas.ClosedDay, "hasVariance" | "status">) => hasVariance && status !== "RESOLVED";
const statusOf = (day: Pick<schemas.ClosedDay, "hasVariance" | "status">) => (!day.hasVariance ? "Adds up" : day.status === "RESOLVED" ? "Resolved" : day.status === "ESCALATED" ? "Passed on" : "Needs a look");

export const DailyClosePage = () => <StoreContent title="Daily close" managersOnly>{(store) => <Close store={store} />}</StoreContent>;

function Close({ store }: { store: Store }) {
    const [params, setParams] = useSearchParams();
    const [today] = useState(() => storeClock(Date.now(), store.timezone).date);
    const asked = z.iso.date().safeParse(params.get("date"));
    const date = asked.success && asked.data <= today ? asked.data : addDays(today, -1);
    const go = (next: string) => setParams((current) => { current.set("date", next); return current; });
    return (
        <>
            <div className="max-w-60"><Field label="Day" type="date" value={date} max={today} onChange={(event) => { if (event.target.value) go(event.target.value); }} /></div>
            <p className="text-sm text-muted-foreground">Midnight to midnight in {store.timezone}. A day is closed by itself, after 02:00 the next night.</p>
            <QueryView query={useStore(store.uuid)}>
                {({ currency }) => (
                    <>
                        {/* Keyed: what was typed about one day isn't about the next */}
                        <Day key={date} store={store} date={date} currency={currency} />
                        <History store={store} currency={currency} onChoose={go} />
                    </>
                )}
            </QueryView>
        </>
    );
}

const cell = "border-b px-3 py-2 text-left";
const number = "border-b px-3 py-2 text-right tabular-nums";

function Day({ store, date, currency }: { store: Store; date: string; currency: string }) {
    return (
        <section aria-label={named(date)} className="grid gap-4 rounded-lg border bg-card p-4 text-sm">
            <h2 className="text-base font-medium">{named(date)}</h2>
            <QueryView query={useClosedDay(store.uuid, date)}>{(day) => (day ? <Figures store={store} day={day} currency={currency} /> : <p><strong>Not closed yet.</strong> There are no figures for this day.</p>)}</QueryView>
        </section>
    );
}

function Figures({ store, day, currency }: { store: Store; day: schemas.DayReport; currency: string }) {
    const dollars = (amount: number) => formatMoney(amount, currency);
    const methods = [["Cash", day.cashDeclared, day.cashRefunds], ["Card reader", day.cardDeclared, day.cardRefunds], ["Online", day.onlineDeclared, day.onlineRefunds]] as const;
    return (
        <>
            <p><strong>{statusOf(day)}</strong></p>
            <div className="overflow-x-auto">
                <table className="w-full max-w-xl">
                    <thead><tr><th scope="col" className={cell}>Paid by</th><th scope="col" className={number}>Taken</th><th scope="col" className={number}>Refunded</th></tr></thead>
                    <tbody>{methods.map(([name, taken, refunded]) => <tr key={name}><th scope="row" className={`${cell} font-normal`}>{name}</th><td className={number}>{dollars(taken)}</td><td className={number}>{dollars(refunded)}</td></tr>)}</tbody>
                    <tfoot><tr className="font-semibold"><th scope="row" className={cell}>All</th><td className={number}>{dollars(day.grossCollected)}</td><td className={number}>{dollars(day.refundsTotal)}</td></tr></tfoot>
                </table>
            </div>
            <p aria-label="Net" role="group">{dollars(day.grossCollected)} taken − {dollars(day.refundsTotal)} refunded − {dollars(day.providerFees)} provider fees = <strong className="text-base">{dollars(day.netCollected)} net</strong></p>
            {day.hasVariance && <Variance store={store} day={day} currency={currency} />}
        </>
    );
}

function Variance({ store, day, currency }: { store: Store; day: schemas.DayReport; currency: string }) {
    const readOnly = useReadOnly();
    const { totalVariance, cashVariance, missingPayments, extraPayments } = day;
    return (
        <section aria-label="What doesn't add up" className="grid justify-items-start gap-3 border-t pt-4">
            <h3 className="font-medium">What doesn't add up</h3>
            <ul className="grid list-disc gap-1 pl-5">
                {totalVariance !== 0 && <li>Payments came to {formatMoney(day.grossCollected, currency)}, and their orders to {formatMoney(day.ordersTotal, currency)}: {difference(totalVariance, currency)}.</li>}
                {cashVariance !== 0 && <li>Cash in the drawers closed that day, all together: {difference(cashVariance, currency)}. <Link to="../drawers" className="underline">See the drawers</Link></li>}
                {missingPayments.length > 0 && <li>Completed orders without a payment: {missingPayments.map((uuid, i) => <span key={uuid}>{i > 0 && ", "}<Link to={`../orders/${uuid}`} className="underline">order {i + 1}</Link></span>)}</li>}
                {extraPayments.length > 0 && <li>Payments still held for cancelled orders: {extraPayments.length}. <Link to="../refunds" className="underline">See the refunds</Link></li>}
            </ul>
            {day.resolutionNotes && <p>{statusOf(day)}{day.resolvedAt && `, ${formatInStoreTz(day.resolvedAt, store.timezone)}`}: {day.resolutionNotes}</p>}
            {unresolved(day) && !readOnly && <Resolve store={store} uuid={day.uuid} />}
        </section>
    );
}

const WAYS = [["EXPLAINED", "I know why"], ["CORRECTED", "It was put right"], ["ACCEPTED", "Accept it as it is"], ["ESCALATED", "Pass it on to someone else"]] as const;
const form = z.object({ resolution: z.enum(["EXPLAINED", "CORRECTED", "ACCEPTED", "ESCALATED"]), resolutionNotes: z.string().trim().min(10, "Say a little more: at least 10 characters").max(1000, "At most 1000 characters") });

function Resolve({ store, uuid }: { store: Store; uuid: string }) {
    const resolve = useResolveDay(store.uuid, uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm<z.infer<typeof form>>({ resolver: zodResolver(form), defaultValues: { resolution: "EXPLAINED", resolutionNotes: "" } });
    return (
        <form noValidate className="grid w-full max-w-md gap-3" onSubmit={handleSubmit((body) => submit(() => resolve.mutateAsync(body)))}>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Select label="What to do with it" options={WAYS} {...register("resolution")} />
            <Field label="What happened" autoComplete="off" error={errors.resolutionNotes?.message} {...register("resolutionNotes")} />
            <p className="text-muted-foreground">Kept with your name. The figures stay as they are.</p>
            <div><Button type="submit" disabled={blocked}>Save</Button></div>
        </form>
    );
}

const columns = (currency: string): Column<schemas.ClosedDay>[] => [
    text("Day", ({ date }) => date), money("Taken", currency, ({ grossCollected }) => grossCollected), money("Refunded", currency, ({ refundsTotal }) => refundsTotal), money("Provider fees", currency, ({ providerFees }) => providerFees),
    money("Net", currency, ({ netCollected }) => netCollected), money("Payments less orders", currency, ({ totalVariance }) => totalVariance), money("Drawer difference", currency, ({ cashVariance }) => cashVariance), text("Status", statusOf),
];

function History({ store, currency, onChoose }: { store: Store; currency: string; onChoose: (date: string) => void }) {
    const [days, setDays] = useState<string>(RANGES[0][0]);
    const [onlyOpen, setOnlyOpen] = useState(false);
    const all = columns(currency);
    return (
        <section aria-label="Closed days" className="grid gap-3">
            <h2 className="font-medium">Closed days</h2>
            <div className="flex flex-wrap items-end gap-4">
                <Select label="Period" options={RANGES} value={days} onChange={(event) => setDays(event.target.value)} />
                <label className="flex h-10 items-center gap-2 text-sm"><input type="checkbox" checked={onlyOpen} onChange={(event) => setOnlyOpen(event.target.checked)} /> Only what isn't resolved</label>
            </div>
            <QueryView query={useClosedDays(store.uuid, Number(days))}>
                {({ reports }) => {
                    const shown = onlyOpen ? reports.filter(unresolved) : reports;
                    if (shown.length === 0) return <p>{onlyOpen ? "Everything is resolved." : "No day was closed in this period."}</p>;
                    return (
                        <>
                            <div className="overflow-x-auto rounded-lg border bg-card">
                                <table className="w-full text-sm">
                                    <thead><tr>{all.map(({ name, number: right }) => <th key={name} scope="col" className={right ? number : cell}>{name}</th>)}</tr></thead>
                                    <tbody>
                                        {shown.map((day) => (
                                            <tr key={day.uuid} className={unresolved(day) ? "font-semibold" : ""}>
                                                {all.map(({ name, number: right, show }, i) => <td key={name} className={right ? number : cell}>{i === 0 ? <Button variant="link" onClick={() => onChoose(day.date)}>{named(day.date)}</Button> : show(day)}</td>)}
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                            <div><Button variant="link" onClick={() => download(fileName(store.name, "daily-close", `last-${days}-days`, onlyOpen ? "unresolved" : undefined, store.timezone), toCsv(all, shown))}>Download CSV</Button></div>
                        </>
                    );
                }}
            </QueryView>
        </section>
    );
}
