import { formatMoney, type schemas } from "@coffee-shop/api-client";
import { useCancelOrder, useSetOrderStatus } from "@coffee-shop/api-client/react";
import { ORDER_TRANSITIONS, type OrderStatus } from "@coffee-shop/shared-types";
import { type FormEvent, useState } from "react";
import { useReadOnly } from "@/app/session";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { refundState } from "@/features/refunds/left";
import { RefundDialog } from "@/features/refunds/refund-dialog";
import { useSubmit } from "@/lib/use-submit";

const ADVANCE = { PREPARING: "Start preparing", READY: "Mark ready", COMPLETED: "Complete" } as const;
type Advance = keyof typeof ADVANCE;

export function OrderActions({ order, store }: { order: schemas.OrderDetail; store: Store }) {
    const readOnly = useReadOnly();
    const setStatus = useSetOrderStatus(store.uuid, order.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [notice, setNotice] = useState<string>();
    // None for a status this version doesn't know
    const possible: readonly OrderStatus[] = ORDER_TRANSITIONS[order.status as OrderStatus] ?? [];
    const next = possible.find((status): status is Advance => status in ADVANCE);
    // The server refunds these on cancelling, and lets only managers do it
    const paid = order.status === "PAID" || order.status === "PREPARING";
    if (readOnly) return null;
    return (
        <div className="grid gap-3">
            <FormError error={error} secondsLeft={secondsLeft} />
            {notice && <p role="status">{notice}</p>}
            <div className="flex flex-wrap gap-3">
                {next && <Button disabled={blocked} onClick={() => void submit(() => setStatus.mutateAsync({ status: next }))}>{ADVANCE[next]}</Button>}
                {possible.includes("CANCELLED") && (store.managed || !paid) && <CancelDialog order={order} store={store} paid={paid} onCancelled={setNotice} />}
                <RefundDialog order={order} store={store} />
            </div>
        </div>
    );
}

function CancelDialog({ order, store, paid, onCancelled }: { order: schemas.OrderDetail; store: Store; paid: boolean; onCancelled: (notice: string) => void }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog trigger="Cancel order…" title={`Cancel ${order.orderNumber}`} open={open} onOpenChange={setOpen}>
            <CancelForm order={order} store={store} paid={paid} onCancelled={(notice) => { setOpen(false); onCancelled(notice); }} />
        </Dialog>
    );
}

function CancelForm({ order, store, paid, onCancelled }: { order: schemas.OrderDetail; store: Store; paid: boolean; onCancelled: (notice: string) => void }) {
    const cancel = useCancelOrder(store.uuid, order.uuid);
    const setStatus = useSetOrderStatus(store.uuid, order.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [reason, setReason] = useState("");
    const [invalid, setInvalid] = useState(false);
    async function send(event: FormEvent) {
        event.preventDefault();
        setInvalid(reason.trim().length < 5);
        if (reason.trim().length < 5) return;
        const done = await submit(async () => {
            if (paid) return cancel.mutateAsync(reason.trim());
            // Not through cancel: that would refund an order paid just now,
            // after this said that nothing would be. This is refused instead.
            await setStatus.mutateAsync({ status: "CANCELLED", reason: reason.trim() });
            return { refundRequested: false };
        });
        if (done) onCancelled(done.refundRequested ? "Order cancelled and a refund requested. See what to do next under Refunds." : "Order cancelled.");
    }
    return (
        <form noValidate onSubmit={send} className="grid gap-4">
            <p>{paid
                ? `This order is paid. Cancelling it also requests a refund of what is left: ${formatMoney(refundState(order).left, order.currency)}.`
                : "This order isn't paid, so there is nothing to refund."}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Field label="Reason" maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} error={invalid ? "Use at least 5 characters" : undefined} />
            <Button type="submit" disabled={blocked}>{paid ? "Cancel and refund" : "Cancel order"}</Button>
        </form>
    );
}
