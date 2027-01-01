import type { schemas } from "@coffee-shop/api-client";
import { useOrderBoard, useRealtimeStatus } from "@coffee-shop/api-client/react";
import { Link } from "react-router";
import { type Store, StoreContent } from "@/app/store-page";
import { QueryView } from "@/components/query-view";
import { clock, label } from "./labels";

const COLUMNS = [["PAID", "To prepare"], ["PREPARING", "Preparing"], ["READY", "Ready"]] as const;

export const BoardPage = () => <StoreContent title="Live orders">{(store) => <Board store={store} />}</StoreContent>;

function Connection() {
    const live = useRealtimeStatus() === "live";
    return (
        <p role="status" className="flex items-center gap-2 text-sm">
            <span aria-hidden className={`size-2.5 rounded-full ${live ? "bg-primary" : "border-2 border-destructive"}`} />
            {live ? "Live" : "Not live. Checking for changes every 30 seconds."}
        </p>
    );
}

function Board({ store }: { store: Store }) {
    const board = useOrderBoard(store.uuid);
    return (
        <>
            <Connection />
            <QueryView query={board}>
                {(orders) => (
                    <div className="grid gap-4 md:grid-cols-3">
                        {COLUMNS.map(([status, name]) => {
                            const column = orders.filter((order) => order.status === status);
                            return (
                                <section key={status} aria-label={name} className="grid content-start gap-3">
                                    <h2 className="font-medium">{name} ({column.length})</h2>
                                    {column.length === 0 && <p className="text-sm text-muted-foreground">None</p>}
                                    <ul className="grid gap-3">{column.map((order) => <Card key={order.uuid} order={order} timezone={store.timezone} />)}</ul>
                                </section>
                            );
                        })}
                    </div>
                )}
            </QueryView>
        </>
    );
}

function Card({ order, timezone }: { order: schemas.BoardOrder; timezone: string }) {
    return (
        <li className="grid gap-2 rounded-lg border bg-card p-3 text-sm">
            <div className="flex justify-between gap-2">
                <Link to={order.uuid} className="font-semibold underline">{order.orderNumber}</Link>
                <span>{clock(order.createdAt, timezone)}</span>
            </div>
            <p className="text-muted-foreground">{[label(order.orderType), order.tableNumber && `Table ${order.tableNumber}`, order.customerName].filter(Boolean).join(" · ")}</p>
            <ul>
                {order.items.map((item) => (
                    <li key={item.uuid}>
                        {item.quantity} × {item.productName}
                        {item.modifiers.length > 0 && <span className="text-muted-foreground"> ({item.modifiers.map(({ optionName }) => optionName).join(", ")})</span>}
                        {item.specialInstructions && <em className="block">{item.specialInstructions}</em>}
                    </li>
                ))}
            </ul>
        </li>
    );
}
