import { formatInStoreTz, formatMoney, type schemas, type StoreDay, storeDayOf } from "@coffee-shop/api-client";
import { useClockedIn, useOpenDrawers, useOrdersByHour, useOrderStats, useStoreToday, useTopProducts } from "@coffee-shop/api-client/react";
import { QueryView } from "@/components/query-view";
import { Bars, ChartCard, Columns, Tile } from "./chart";
import { type Column, count, fileName, money, text } from "./csv";

type Props = { store: schemas.StoreDetail };
const hours = Array.from({ length: 24 }, (_, hour) => hour);
const oclock = (hour: number) => `${String(hour).padStart(2, "0")}:00`;
const names = (people: Array<{ firstName: string | null; lastName: string | null }>) => people.map(({ firstName, lastName }) => [firstName, lastName].filter(Boolean).join(" ")).join(", ");

export function StoreDashboard({ store }: Props) {
    const dollars = (minor: number) => formatMoney(minor, store.currency);
    return (
        <QueryView query={useStoreToday(store.uuid)}>
            {({ date, timezone, orders, revenue }) => {
                // The server's word on which day it is there, so that midnight
                // moves everything below along
                const day = storeDayOf(date, timezone);
                return (
                    <>
                        <p className="text-sm text-muted-foreground">Today, {formatInStoreTz(day.start, timezone, { dateStyle: "full" })} ({timezone}). Updated every minute.</p>
                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            <Tile label="Net sales" value={dollars(revenue.today)}>{dollars(revenue.gross)} taken, {dollars(revenue.refunds)} refunded, {dollars(revenue.providerFees)} in provider fees</Tile>
                            <Tile label="Orders placed" value={orders.today.toLocaleString()}>{orders.completed.toLocaleString()} completed</Tile>
                            <Average store={store} day={day} />
                            <ClockedIn store={store} timezone={timezone} />
                            <Drawers store={store} />
                        </div>
                        <div className="grid items-start gap-3 xl:grid-cols-2">
                            <ByHour store={store} day={day} timezone={timezone} />
                            <Products store={store} day={day} timezone={timezone} />
                        </div>
                    </>
                );
            }}
        </QueryView>
    );
}

function Average({ store, day }: Props & { day: StoreDay }) {
    return (
        <QueryView query={useOrderStats(store.uuid, day)}>
            {({ completedOrders, averageOrderValue }) => <Tile label="Average completed order" value={completedOrders ? formatMoney(averageOrderValue, store.currency) : "–"} />}
        </QueryView>
    );
}

function ClockedIn({ store, timezone }: Props & { timezone: string }) {
    return (
        <QueryView query={useClockedIn(store.uuid)}>
            {(entries) => (
                <Tile label="Staff clocked in" value={entries.length.toLocaleString()}>
                    {entries.map(({ clockInAt, user }) => `${names([user])} since ${formatInStoreTz(clockInAt, timezone, { weekday: "short", hour: "numeric", minute: "2-digit" })}`).join(", ")}
                </Tile>
            )}
        </QueryView>
    );
}

function Drawers({ store }: Props) {
    return (
        <QueryView query={useOpenDrawers(store.uuid)}>
            {(drawers) => <Tile label="Open cash drawers" value={drawers.length.toLocaleString()}>{drawers.map(({ drawerNumber, terminalId, user }) => [drawerNumber ?? terminalId, user && names([user])].filter(Boolean).join(": ")).join(", ")}</Tile>}
        </QueryView>
    );
}

type Today = Props & { day: StoreDay; timezone: string };
const hourColumns: Column<{ hour: number; orders: number }>[] = [text("Hour", ({ hour }) => oclock(hour)), count("Orders", ({ orders }) => orders)];
function ByHour({ store, day, timezone }: Today) {
    return (
        <QueryView query={useOrdersByHour(store.uuid, day)}>
            {(found) => {
                // An hour that isn't in the answer had no orders
                const rows = found.length === 0 ? [] : hours.map((hour) => ({ hour, orders: found.find((other) => other.hour === hour)?.orders ?? 0 }));
                return (
                    <ChartCard
                        title="Orders by hour" note="When they were placed, cancelled ones included." empty="No orders yet today." rows={rows}
                        file={fileName(store.name, "orders-by-hour", day.date, timezone)} columns={hourColumns}
                    >
                        <Columns name="Orders by hour" x={`Hour (${timezone})`} y="Orders" labelEvery={6} format={(value) => value.toLocaleString()} points={rows.map(({ hour, orders }) => ({ label: oclock(hour), value: orders, detail: "" }))} />
                    </ChartCard>
                );
            }}
        </QueryView>
    );
}

const productColumns = (currency: string): Column<{ key: string; name: string; quantitySold: number; revenue: number }>[] =>
    [text("Product", ({ name }) => name), count("Sold", ({ quantitySold }) => quantitySold), money("Sales", currency, ({ revenue }) => revenue)];
function Products({ store, day, timezone }: Today) {
    return (
        <QueryView query={useTopProducts(store.uuid, day)}>
            {(products) => {
                const rows = products.map(({ product, quantitySold, revenue }, i) => ({ key: product?.uuid ?? `${i}`, name: product?.name ?? "Deleted product", quantitySold, revenue }));
                return (
                    <ChartCard
                        title="Top products" note="The ten sold most, in completed orders placed today." empty="No completed orders yet today." rows={rows}
                        file={fileName(store.name, "top-products", day.date, timezone)} columns={productColumns(store.currency)}
                    >
                        <Bars measure="Number sold" format={(value) => value.toLocaleString()} points={rows.map(({ key, name, quantitySold }) => ({ key, label: name, value: quantitySold }))} />
                    </ChartCard>
                );
            }}
        </QueryView>
    );
}
