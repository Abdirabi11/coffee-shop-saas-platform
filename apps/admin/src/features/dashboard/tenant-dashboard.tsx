import { formatInStoreTz, formatMoney, type schemas } from "@coffee-shop/api-client";
import { useRevenueTrend, useStoreComparison, useStores, useTenantOverview } from "@coffee-shop/api-client/react";
import { useSearchParams } from "react-router";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Bars, ChartCard, Columns, Tile } from "./chart";
import { type Column, count, fileName, money, text } from "./csv";
import { everyDay, lastDays } from "./range";

const RANGES = [["7", "Last 7 days"], ["30", "Last 30 days"], ["90", "Last 90 days"]] as const;

export function TenantDashboard({ business }: { business: string }) {
    return <QueryView query={useStores()}>{(stores) => (stores.length === 0 ? null : <Figures business={business} stores={stores} />)}</QueryView>;
}

function Figures({ business, stores }: { business: string; stores: schemas.StoreListItem[] }) {
    const [params, setParams] = useSearchParams();
    const [days] = RANGES.find(([value]) => value === params.get("days")) ?? RANGES[1];
    const currency = stores[0]!.currency; // orders are in one currency for now
    const timezones = [...new Set(stores.map(({ timezone }) => timezone))];
    const dollars = (minor: number) => formatMoney(minor, currency);
    return (
        <QueryView query={useTenantOverview()}>
            {({ revenue, revenueDetail, completedOrders, averageOrderValue, generatedAt }) => (
                <>
                    <p className="text-sm text-muted-foreground">
                        {timezones.length === 1
                            ? `Today, ${formatInStoreTz(generatedAt, timezones[0], { dateStyle: "full" })} (${timezones[0]}).`
                            : `Today. Your stores are in ${timezones.length} time zones, and each counts its own day, from its own midnight.`} Updated every minute.
                    </p>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <Tile label="Net sales today" value={dollars(revenue)}>{dollars(revenueDetail.gross)} taken, {dollars(revenueDetail.refunds)} refunded, {dollars(revenueDetail.providerFees)} in provider fees</Tile>
                        <Tile label="Completed orders today" value={completedOrders.toLocaleString()} />
                        <Tile label="Average completed order" value={completedOrders ? dollars(averageOrderValue) : "–"} />
                    </div>
                    <div className="max-w-60"><Select label="Period" options={RANGES} value={days} onChange={(event) => setParams({ days: event.target.value })} /></div>
                    <Period business={business} currency={currency} days={Number(days)} now={generatedAt} timezones={timezones} />
                </>
            )}
        </QueryView>
    );
}

type Day = { period: string; gross?: number; refunds?: number; providerFees?: number; revenue?: number; orderCount?: number };
const dayColumns = (currency: string): Column<Day>[] => [
    text("Day", ({ period }) => period), money("Taken", currency, ({ gross }) => gross ?? 0), money("Refunded", currency, ({ refunds }) => refunds ?? 0),
    money("Provider fees", currency, ({ providerFees }) => providerFees ?? 0), money("Net", currency, ({ revenue }) => revenue ?? 0), count("Payments", ({ orderCount }) => orderCount ?? 0),
];
const storeColumns = (currency: string): Column<schemas.StoreComparison>[] =>
    [text("Store", ({ storeName }) => storeName), money("Net", currency, ({ revenue }) => revenue), count("Payments", ({ orderCount }) => orderCount), count("Clocked in now", ({ staffOnShift }) => staffOnShift)];

function Period({ business, currency, days, now, timezones }: { business: string; currency: string; days: number; now: string; timezones: string[] }) {
    const range = lastDays(days, now, timezones);
    const zone = timezones.length === 1 ? timezones[0]! : "each-stores-time";
    const dollars = (minor: number) => formatMoney(minor, currency);
    const shortDay = (date: string) => formatInStoreTz(`${date}T00:00:00Z`, "UTC", { day: "numeric", month: "short" });
    const named = (what: string) => fileName(business, what, `${range.from}-to-${range.to}`, zone);
    const edges = timezones.length > 1 ? " The first and last day can be cut short for stores in other time zones." : "";
    return (
        <div className="grid items-start gap-3 xl:grid-cols-2">
            <QueryView query={useRevenueTrend(range)}>
                {({ data, totals }) => {
                    const rows = data.length === 0 ? [] : everyDay(data, range.from, range.to);
                    return (
                        <ChartCard
                            title="Net sales by day" note={`${dollars(totals.revenue)} in all, from ${totals.orders.toLocaleString()} ${totals.orders === 1 ? "payment" : "payments"}.${edges}`} empty="No payments in this period." rows={rows} file={named("net-sales-by-day")}
                            columns={dayColumns(currency)}
                        >
                            <Columns
                                name="Net sales by day" x="Day, at each store" y={`Net sales (${currency})`} smallest={100} labelEvery={Math.ceil(rows.length / 5)} format={dollars}
                                points={rows.map(({ period, revenue = 0, orderCount = 0 }) => ({ label: shortDay(period), value: revenue, detail: `${orderCount} ${orderCount === 1 ? "payment" : "payments"}` }))}
                            />
                        </ChartCard>
                    );
                }}
            </QueryView>
            <QueryView query={useStoreComparison(range)}>
                {(stores) => (
                    <ChartCard
                        title="Stores compared" note="Stores in business only. Sales of a closed store still count in the figures by day." empty="No store is in business." rows={stores} file={named("stores")}
                        columns={storeColumns(currency)}
                    >
                        <Bars measure={`Net sales (${currency})`} format={dollars} points={stores.map(({ storeUuid, storeName, revenue }) => ({ key: storeUuid, label: storeName, value: revenue }))} />
                    </ChartCard>
                )}
            </QueryView>
        </div>
    );
}
