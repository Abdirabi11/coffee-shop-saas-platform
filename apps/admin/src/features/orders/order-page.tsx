import { ApiError, formatInStoreTz, formatMoney, type schemas } from "@coffee-shop/api-client";
import { useOrder, useReceipt, useRefunds } from "@coffee-shop/api-client/react";
import { type ReactNode, useState } from "react";
import { Link, useParams } from "react-router";
import { useAccount } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { RefundCard } from "@/features/refunds/refunds-page";
import { label, paymentLabel, refundLabel } from "./labels";
import { OrderActions } from "./order-actions";

export function OrderPage() {
    const { orderUuid = "" } = useParams();
    return <StoreContent title="Order">{(store) => <OrderView key={orderUuid} store={store} orderUuid={orderUuid} />}</StoreContent>;
}

const NotHere = () => <p>There's no such order at this store. <Link to="../orders" className="underline">Live orders</Link></p>;

function OrderView({ store, orderUuid }: { store: Store; orderUuid: string }) {
    const query = useOrder(store.uuid, orderUuid);
    if (query.error instanceof ApiError && query.error.status === 404) return <NotHere />;
    return <QueryView query={query}>{(order) => order.storeUuid === store.uuid ? <Order order={order} store={store} /> : <NotHere />}</QueryView>;
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
    <section aria-label={title} className="grid content-start gap-3 rounded-lg border bg-card p-4 text-sm">
        <h3 className="font-medium">{title}</h3>
        {children}
    </section>
);

const Rows = ({ rows }: { rows: Array<[name: string, value: ReactNode] | false | null | undefined | "" | 0> }) => (
    <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-1">
        {rows.map((row) => row ? <div key={row[0]} className="contents"><dt className="text-muted-foreground">{row[0]}</dt><dd className="text-right tabular-nums">{row[1]}</dd></div> : null)}
    </dl>
);

function Order({ order, store }: { order: schemas.OrderDetail; store: Store }) {
    const money = (amount: number) => formatMoney(amount, order.currency);
    const payment = order.payments[0];
    return (
        <>
            <div className="grid gap-1">
                <h2 className="text-lg font-semibold">{order.orderNumber} · {label(order.status)}</h2>
                <p className="text-sm text-muted-foreground">
                    {[label(order.orderType), order.tableNumber && `Table ${order.tableNumber}`, order.customerName, order.customerPhone].filter(Boolean).join(" · ")}
                </p>
                {order.customerNotes && <p className="text-sm">“{order.customerNotes}”</p>}
            </div>
            <OrderActions order={order} store={store} />
            <div className="grid gap-4 lg:grid-cols-2">
                <Section title="Items">
                    <ul className="grid gap-2">
                        {order.items.map((item) => (
                            <li key={item.uuid} className="flex justify-between gap-4">
                                <div>
                                    {item.quantity} × {item.productName}
                                    {item.selectedOptions?.map(({ groupName, optionName }, index) => <span key={index} className="block text-muted-foreground">{groupName && `${groupName}: `}{optionName}</span>)}
                                    {item.specialInstructions && <em className="block">{item.specialInstructions}</em>}
                                </div>
                                <span className="tabular-nums">{money(item.subtotal)}</span>
                            </li>
                        ))}
                    </ul>
                    <Rows rows={[
                        ["Subtotal", money(order.subtotal)],
                        order.discountAmount && ["Discount", `−${money(order.discountAmount)}`],
                        order.serviceCharge && ["Service charge", money(order.serviceCharge)],
                        order.deliveryFee && ["Delivery", money(order.deliveryFee)],
                        ["Tax", money(order.taxAmount)],
                        ["Total", <strong key="total">{money(order.totalAmount)}</strong>],
                        order.tipAmount && ["Tip", money(order.tipAmount)],
                    ]} />
                </Section>
                <Section title="Payment">
                    {payment ? (
                        <Rows rows={[
                            ["Status", paymentLabel(payment.status)],
                            ["Method", label(payment.provider ?? payment.paymentMethod)],
                            ["Amount", money(payment.amount)],
                            payment.amountTendered !== null && ["Cash given", money(payment.amountTendered)],
                            payment.changeGiven !== null && ["Change", money(payment.changeGiven)],
                            (payment.paidAt ?? payment.processedAt) && ["Paid", formatInStoreTz(payment.paidAt ?? payment.processedAt ?? "", store.timezone)],
                        ]} />
                    ) : <p>Nothing has been paid.</p>}
                    {payment && store.managed && (payment.paidAt ?? payment.processedAt) && <Receipt store={store} paymentUuid={payment.uuid} />}
                </Section>
                {order.refunds.length > 0 && <Section title="Refunds">{store.managed ? <ManagedRefunds order={order} store={store} /> : (
                    <ul>{order.refunds.map(({ uuid, amount, status }) => <li key={uuid}>{money(amount)} · {refundLabel(status)}</li>)}</ul>
                )}</Section>}
                <Section title="Timeline"><Timeline order={order} timezone={store.timezone} /></Section>
            </div>
        </>
    );
}

// The order itself doesn't say what happens next with a refund; this does
const ManagedRefunds = ({ order, store }: { order: schemas.OrderDetail; store: Store }) => (
    <QueryView query={useRefunds(store.uuid, { orderUuid: order.uuid, limit: 100 })}>
        {({ refunds }) => <ul className="grid gap-3">{refunds.map((refund) => <RefundCard key={refund.uuid} refund={refund} store={store} linked={false} />)}</ul>}
    </QueryView>
);

function Timeline({ order, timezone }: { order: schemas.OrderDetail; timezone: string }) {
    const { uuid: me } = useAccount();
    const paidAt = order.payments[0]?.paidAt ?? order.payments[0]?.processedAt;
    const steps = [
        { uuid: "placed", toStatus: "Placed", createdAt: order.createdAt, reason: null, changedBy: null },
        // The history has no row for a payment at the till; the payment has its time
        ...(paidAt && !order.statusHistory.some(({ toStatus }) => toStatus === "PAID") ? [{ uuid: "paid", toStatus: "PAID", createdAt: paidAt, reason: null, changedBy: null }] : []),
        ...[...order.statusHistory].reverse(), // the server sends the latest first
    ];
    return (
        <ol className="grid gap-2">
            {steps.map(({ uuid, toStatus, createdAt, reason, changedBy }) => (
                <li key={uuid}>
                    <span className="text-muted-foreground">{formatInStoreTz(createdAt, timezone)}</span> {uuid === "placed" ? toStatus : label(toStatus)}{changedBy === me && ", by you"}
                    {reason && <span className="block">“{reason}”</span>}
                </li>
            ))}
        </ol>
    );
}

function Receipt({ store, paymentUuid }: { store: Store; paymentUuid: string }) {
    const [shown, setShown] = useState(false);
    const query = useReceipt(store.uuid, paymentUuid, { enabled: shown });
    if (!shown) return <div><Button variant="outline" onClick={() => setShown(true)}>Show receipt</Button></div>;
    return (
        <QueryView query={query}>
            {(receipt) => {
                const money = (amount: number) => formatMoney(amount, receipt.currency);
                return (
                    <div role="group" aria-label="Receipt" className="grid gap-3 border border-dashed p-4">
                        <p className="text-center"><strong>{receipt.storeName}</strong>{receipt.storeAddress && <span className="block">{receipt.storeAddress}</span>}</p>
                        <p className="break-all">{receipt.receiptNumber}<br />{formatInStoreTz(receipt.orderDate, store.timezone)}</p>
                        <Rows rows={receipt.items.map((item, index) => [`${index + 1}. ${item.quantity} × ${item.name}${item.options ? ` (${item.options})` : ""}`, money(item.subtotal)])} />
                        <Rows rows={[
                            ["Subtotal", money(receipt.subtotal)], receipt.discount && ["Discount", `−${money(receipt.discount)}`], ["Tax", money(receipt.tax)],
                            ["Total", <strong key="total">{money(receipt.total)}</strong>], ["Paid by", receipt.paymentMethod],
                            receipt.amountTendered !== undefined && ["Cash given", money(receipt.amountTendered)],
                            receipt.changeGiven !== undefined && ["Change", money(receipt.changeGiven)],
                        ]} />
                    </div>
                );
            }}
        </QueryView>
    );
}
