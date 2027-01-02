import { useState } from "react";
import { decimalMoney, formatInStoreTz, formatMoney, type schemas, storeClock } from "@coffee-shop/api-client";
import { DRAWER_LIMIT, useDrawerSessions, useShiftReport, useStore } from "@coffee-shop/api-client/react";
import { useSearchParams } from "react-router";
import { useAccount } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { type Column, download, fileName, text, toCsv } from "@/features/dashboard/csv";
import { label, paymentLabel } from "@/features/orders/labels";
import { DrawerSignOff } from "@/features/time/requests";
import { difference, drawerStatus, waits } from "./words";

type Session = schemas.DrawerSession;
const RANGES = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;
const nameOf = ({ user }: Session) => [user?.firstName, user?.lastName].filter(Boolean).join(" ") || "Unknown";
const drawerOf = ({ drawerNumber, terminalId }: Session) => drawerNumber ?? terminalId ?? "–";

export const DrawersPage = () => <StoreContent title="Drawers" managersOnly>{(store) => <Sessions store={store} />}</StoreContent>;

function Sessions({ store }: { store: Store }) {
    const [params, setParams] = useSearchParams();
    const [days] = RANGES.find(([value]) => value === params.get("days")) ?? RANGES[0];
    const onlyWaiting = params.get("show") === "waiting";
    const set = (name: string, value: string) => setParams((current) => { current.set(name, value); return current; });
    const query = useDrawerSessions(store.uuid, Number(days));
    return (
        <>
            <div className="flex flex-wrap items-end gap-3">
                <Select label="Opened in the" options={RANGES} value={days} onChange={(event) => set("days", event.target.value)} />
                <Select label="Show" options={[["all", "All drawers"], ["waiting", "Waiting for a count or a sign-off"]]} value={onlyWaiting ? "waiting" : "all"} onChange={(event) => set("show", event.target.value)} />
            </div>
            <p className="text-sm text-muted-foreground">Times are in {store.timezone}.</p>
            <QueryView query={useStore(store.uuid)}>
                {({ currency }) => (
                    <QueryView query={query}>
                        {({ sessions }) => {
                            const shown = onlyWaiting ? sessions.filter(waits) : sessions;
                            return (
                                <>
                                    {sessions.length === DRAWER_LIMIT && <p>These are the latest {DRAWER_LIMIT}; there may be older ones.</p>}
                                    {shown.length === 0 ? <p>{onlyWaiting ? "None are waiting." : "No drawer was opened in this time."}</p> : (
                                        <>
                                            <Table store={store} currency={currency} sessions={shown} />
                                            <div><Button variant="link" onClick={() => download(fileName(store.name, "drawers", `last-${days}-days`, onlyWaiting ? "waiting" : undefined, store.timezone), toCsv(csvColumns(store.timezone, currency), shown))}>Download CSV</Button></div>
                                        </>
                                    )}
                                </>
                            );
                        }}
                    </QueryView>
                )}
            </QueryView>
        </>
    );
}

// Empty, and not 0.00, for what isn't known
const amount = (name: string, currency: string, of: (session: Session) => number | null): Column<Session> =>
    text(`${name} (${currency})`, (session) => { const value = of(session); return value === null ? "" : decimalMoney(value, currency); });
const csvColumns = (timezone: string, currency: string): Column<Session>[] => {
    const at = (instant: string | null) => (instant ? Object.values(storeClock(instant, timezone)).join(" ") : "");
    return [
        text("Opened", ({ sessionStart }) => at(sessionStart)), text("Closed", ({ sessionEnd }) => at(sessionEnd)), text("Drawer", drawerOf), text("Cashier", nameOf),
        amount("Starting cash", currency, ({ openingBalance }) => openingBalance), amount("Expected cash", currency, ({ expectedCash }) => expectedCash), amount("Counted cash", currency, ({ actualCash }) => actualCash),
        amount("Difference", currency, ({ cashVariance }) => cashVariance), amount("Sales", currency, ({ totalSales }) => totalSales), text("Status", drawerStatus),
    ];
};

const cell = "border-b px-3 py-2 text-left";
function Table({ store, currency, sessions }: { store: Store; currency: string; sessions: Session[] }) {
    const at = (instant: string | null) => (instant ? formatInStoreTz(instant, store.timezone) : "–");
    const dollars = (value: number | null) => (value === null ? "–" : formatMoney(value, currency));
    return (
        <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-sm">
                <thead><tr>{["Cashier", "Drawer", "Opened", "Closed", "Expected", "Counted", "Difference", "Status", "Report"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                <tbody>
                    {sessions.map((session) => (
                        <tr key={session.uuid}>
                            <th scope="row" className={`${cell} font-normal`}>{nameOf(session)}</th>
                            <td className={cell}>{drawerOf(session)}</td>
                            <td className={cell}>{at(session.sessionStart)}</td>
                            <td className={cell}>{at(session.sessionEnd)}</td>
                            <td className={`${cell} tabular-nums`}>{dollars(session.expectedCash)}</td>
                            <td className={`${cell} tabular-nums`}>{dollars(session.actualCash)}</td>
                            <td className={`${cell} tabular-nums ${session.cashVariance ? "font-semibold" : ""}`}>{session.cashVariance === null ? "–" : difference(session.cashVariance, currency)}</td>
                            <td className={`${cell} ${waits(session) ? "font-semibold" : ""}`}>{drawerStatus(session)}</td>
                            <td className={cell}><Report store={store} session={session} /></td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}

function Report({ store, session }: { store: Store; session: Session }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog drawer reads trigger="Report…" label={`Report of ${nameOf(session)}, ${drawerOf(session)}`} title={`${nameOf(session)}, drawer ${drawerOf(session)}`} open={open} onOpenChange={setOpen}>
            <Shift store={store} session={session} />
        </Dialog>
    );
}

function Shift({ store, session }: { store: Store; session: Session }) {
    const { uuid: me } = useAccount();
    return (
        <QueryView query={useShiftReport(store.uuid, session.uuid)}>
            {({ drawer: { currency, status }, session: { duration }, balances, transactions, variance, closingNotes, transactionLog }) => {
                const dollars = (value: number | null) => (value === null ? "Not counted" : formatMoney(value, currency));
                const { cash, card, voided, offline } = transactions;
                const lines: Array<[name: string, value: string]> = [
                    ["Open for", duration], ["Starting cash", dollars(balances.openingBalance)], [`Cash sales (${cash.count})`, dollars(cash.total)], [`Card reader sales (${card.count})`, dollars(card.total)],
                    ["Cash paid back", dollars(balances.cashRefunds)], [`Voided (${voided.count})`, dollars(voided.total)],
                    [status === "OPEN" ? "Should be in it now" : "Expected cash", balances.expectedCash === null ? "–" : dollars(balances.expectedCash)], ["Counted cash", dollars(balances.actualCash)],
                ];
                return (
                    <div className="grid gap-4 text-sm">
                        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
                            {lines.map(([name, value]) => <div key={name} className="contents"><dt className="text-muted-foreground">{name}</dt><dd className="text-right tabular-nums">{value}</dd></div>)}
                            {balances.cashVariance !== null && <div className="contents font-semibold"><dt>Difference</dt><dd className="text-right tabular-nums">{difference(balances.cashVariance, currency)}</dd></div>}
                        </dl>
                        {offline.count > 0 && (
                            <p className="rounded-md border border-primary p-3">
                                {offline.count} {offline.count === 1 ? "sale was" : "sales were"} taken while the till was offline. Cash collected for {offline.count === 1 ? "it" : "them"}, compared with what the server charged: <strong>{offline.variance === 0 ? "no difference" : difference(offline.variance, currency)}</strong>.
                            </p>
                        )}
                        {closingNotes && <p>Note: {closingNotes}</p>}
                        {variance.approved && <p>The difference was signed off.</p>}
                        {status === "RECONCILING" && (session.user?.uuid === me
                            ? <p>This was your own drawer, so someone else has to sign it off.</p>
                            : <DrawerSignOff store={store} drawer={{ drawerUuid: session.uuid, expectedCash: balances.expectedCash, actualCash: balances.actualCash, variance: balances.cashVariance }} />)}
                        <section aria-label="Sales" className="grid gap-2">
                            <h3 className="font-medium">Sales</h3>
                            {transactionLog.length === 0 && <p>None.</p>}
                            <ul className="grid gap-1">
                                {transactionLog.map(({ orderNumber, amount, method, processedAt, status: payment, offlineSale }, i) => (
                                    <li key={i} className={offlineSale?.variance ? "font-semibold" : ""}>
                                        {orderNumber} · {label(method)} · {formatMoney(amount, currency)}{processedAt && ` · ${formatInStoreTz(processedAt, store.timezone, { timeStyle: "short" })}`}{payment !== "COMPLETED" && ` · ${paymentLabel(payment)}`}
                                        {offlineSale && ` · Offline, ${formatMoney(offlineSale.collectedAmount, currency)} collected${offlineSale.variance ? ` (${difference(offlineSale.variance, currency)})` : ""}`}
                                    </li>
                                ))}
                            </ul>
                        </section>
                    </div>
                );
            }}
        </QueryView>
    );
}
