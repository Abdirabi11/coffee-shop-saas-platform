import { formatInStoreTz, formatMoney, type schemas } from "@coffee-shop/api-client";
import { useRefunds } from "@coffee-shop/api-client/react";
import { Link } from "react-router";
import { useAccount } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { QueryView } from "@/components/query-view";
import { refundLabel } from "@/features/orders/labels";
import { NextStep } from "./next-step";

export const RefundsPage = () => (
    <StoreContent title="Refunds" managersOnly>
        {(store) => (
            <>
                <Queue store={store} title="Waiting for approval" status="PENDING_APPROVAL" />
                <Queue store={store} title="Waiting to be paid back" status="REQUESTED" />
            </>
        )}
    </StoreContent>
);

function Queue({ store, title, status }: { store: Store; title: string; status: "PENDING_APPROVAL" | "REQUESTED" }) {
    return (
        <section aria-label={title} className="grid gap-3">
            <h2 className="font-medium">{title}</h2>
            <QueryView query={useRefunds(store.uuid, { status, limit: 100 })}>
                {({ refunds, nextCursor }) => (
                    <>
                        {refunds.length === 0 && <p>None.</p>}
                        {nextCursor && <p>These are the latest 100. Older ones show as these are dealt with.</p>}
                        <ul className="grid gap-3">{refunds.map((refund) => <RefundCard key={refund.uuid} refund={refund} store={store} />)}</ul>
                    </>
                )}
            </QueryView>
        </section>
    );
}

// Keyed by its step where it is listed: once that changes, so does what to do
export function RefundCard({ refund, store, linked = true }: { refund: schemas.Refund; store: Store; linked?: boolean }) {
    const { uuid: me } = useAccount();
    return (
        <li className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
            <p>
                <strong>{formatMoney(refund.amount, refund.currency)}</strong>
                {linked && <> for <Link to={`../orders/${refund.orderUuid}`} className="underline">{refund.orderNumber}</Link></>}
                {" · "}{refundLabel(refund.status)}
            </p>
            <p className="text-muted-foreground">
                {formatInStoreTz(refund.requestedAt, store.timezone)}{refund.requestedBy === me && ", by you"}: {refund.reason}
            </p>
            {refund.rejection && <p>Rejected: {refund.rejection.reason}</p>}
            {refund.failureReason && <p>Failed: {refund.failureReason}</p>}
            <NextStep key={refund.nextAction} refund={refund} store={store} />
        </li>
    );
}
