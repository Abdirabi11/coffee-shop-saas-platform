import { formatInStoreTz, formatMoney, type schemas, storeClock, storeDayOf } from "@coffee-shop/api-client";
import { type OrderFilters, useOrders } from "@coffee-shop/api-client/react";
import { OrderStatus, OrderType } from "@coffee-shop/shared-types";
import { Link, useSearchParams } from "react-router";
import { z } from "zod";
import { type Store, StoreContent } from "@/app/store-page";
import { Field } from "@/components/field";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { type Column, download, fileName, money, text, toCsv } from "@/features/dashboard/csv";
import { label, paymentLabel } from "./labels";

// The filters live in the address, which anyone can edit: what isn't valid is
// left out
const filters = z.object({
    status: z.enum(OrderStatus).optional().catch(undefined),
    type: z.enum(OrderType).optional().catch(undefined),
    search: z.string().optional(),
    from: z.iso.date().optional().catch(undefined),
    to: z.iso.date().optional().catch(undefined),
    page: z.coerce.number().int().min(1).catch(1),
});

const choices = (all: string, values: object) => [["", all] as const, ...Object.values(values).map((value: string) => [value, label(value)] as const)];

// A shift supervisor may see the board, not this
export const OrderListPage = () => <StoreContent title="All orders" managersOnly>{(store) => <OrderList store={store} />}</StoreContent>;

function OrderList({ store }: { store: Store }) {
    const [params, setParams] = useSearchParams();
    const { status, type, search, from, to, page } = filters.parse(Object.fromEntries(params));
    const asked: OrderFilters = {
        page, limit: 20, status, orderType: type, search: search || undefined,
        // Days at the store; the server takes instants, the last one included
        startDate: from && storeDayOf(from, store.timezone).start.toISOString(),
        endDate: to && new Date(storeDayOf(to, store.timezone).end.getTime() - 1).toISOString(),
    };
    const go = (next: number) => setParams((current) => { current.set("page", String(next)); return current; });
    return (
        <>
            <form
                key={params.toString()}
                role="search"
                className="flex flex-wrap items-end gap-3"
                onSubmit={(event) => {
                    event.preventDefault();
                    const entries = [...new FormData(event.currentTarget)].filter((entry): entry is [string, string] => typeof entry[1] === "string" && entry[1].trim() !== "");
                    setParams(entries);
                }}
            >
                <Field label="Number, name or phone" type="search" name="search" defaultValue={search} />
                <Select label="Status" name="status" defaultValue={status ?? ""} options={choices("Any status", OrderStatus)} />
                <Select label="Type" name="type" defaultValue={type ?? ""} options={choices("Any type", OrderType)} />
                <Field label="From" type="date" name="from" defaultValue={from} />
                <Field label="To" type="date" name="to" defaultValue={to} />
                <Button type="submit">Search</Button>
            </form>
            <p className="text-sm text-muted-foreground">Days and times are in {store.timezone}.</p>
            <QueryView query={useOrders(store.uuid, asked)}>
                {({ orders, pagination }) => orders.length === 0 ? <p>No orders match.</p> : (
                    <>
                        <OrderTable orders={orders} timezone={store.timezone} />
                        <div><Button variant="link" onClick={() => download(fileName(store.name, "orders", status, type, search, from && `from-${from}`, to && `to-${to}`, `page-${page}`, store.timezone), toCsv(csvColumns(store.timezone, orders[0]!.currency), orders))}>Download these {orders.length} as CSV</Button></div>
                        <nav aria-label="Pages" className="flex items-center gap-3 text-sm">
                            <Button variant="outline" disabled={page <= 1} onClick={() => go(page - 1)}>Previous</Button>
                            <span>Page {pagination.page} of {pagination.totalPages}, {pagination.total} in all</span>
                            <Button variant="outline" disabled={page >= pagination.totalPages} onClick={() => go(page + 1)}>Next</Button>
                        </nav>
                    </>
                )}
            </QueryView>
        </>
    );
}

const csvColumns = (timezone: string, currency: string): Column<schemas.OrderRow>[] => [
    text("Order", ({ orderNumber }) => orderNumber), text("Placed", ({ createdAt }) => Object.values(storeClock(createdAt, timezone)).join(" ")), text("Type", ({ orderType }) => label(orderType)),
    text("Customer", ({ customerName }) => customerName ?? ""), text("Status", ({ status }) => label(status)), text("Payment", ({ payments }) => (payments[0] ? paymentLabel(payments[0].status) : "None")), money("Total", currency, ({ totalAmount }) => totalAmount),
];

const cell = "border-b px-3 py-2 text-left";
function OrderTable({ orders, timezone }: { orders: schemas.OrderRow[]; timezone: string }) {
    return (
        <div className="overflow-x-auto rounded-lg border bg-card">
            <table className="w-full text-sm">
                <thead><tr>{["Order", "Placed", "Type", "Customer", "Status", "Payment", "Total"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                <tbody>
                    {orders.map(({ uuid, orderNumber, createdAt, orderType, customerName, status, payments, totalAmount, currency }) => (
                        <tr key={uuid}>
                            <td className={cell}><Link to={`../orders/${uuid}`} className="underline">{orderNumber}</Link></td>
                            <td className={cell}>{formatInStoreTz(createdAt, timezone)}</td>
                            <td className={cell}>{label(orderType)}</td>
                            <td className={cell}>{customerName ?? "–"}</td>
                            <td className={cell}>{label(status)}</td>
                            <td className={cell}>{payments[0] ? paymentLabel(payments[0].status) : "None"}</td>
                            <td className={`${cell} tabular-nums`}>{formatMoney(totalAmount, currency)}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </div>
    );
}
