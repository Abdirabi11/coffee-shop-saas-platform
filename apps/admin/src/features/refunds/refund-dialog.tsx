import { ApiError, formatMoney, newIdempotencyKey, parseMoneyInput, type schemas } from "@coffee-shop/api-client";
import { useRequestRefund } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useState } from "react";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { refundState } from "./left";
import { NextStep } from "./next-step";

export function RefundDialog({ order, store }: { order: schemas.OrderDetail; store: Store }) {
    const [open, setOpen] = useState(false);
    const [locked, setLocked] = useState(false);
    // Stays while open: after a full refund it still says how to pay it back
    if (!open && refundState(order).left === 0) return null;
    return (
        <Dialog trigger="Refund…" title={`Refund ${order.orderNumber}`} open={open} locked={locked} onOpenChange={(next) => { setOpen(next); setLocked(false); }}>
            <RefundForm order={order} store={store} onUnsure={setLocked} />
        </Dialog>
    );
}

// Said no, so nothing happened. Anything else, no answer included, leaves it
// open whether the refund was made.
const refused = (error: unknown) =>
    error instanceof ApiError && error.status < 500 && error.status !== 429 && error.code !== "IDEMPOTENCY_IN_PROGRESS";

const asInput = (minor: number) => `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, "0")}`;

function RefundForm({ order, store, onUnsure }: { order: schemas.OrderDetail; store: Store; onUnsure: (unsure: boolean) => void }) {
    // As it was on opening: the order is fetched again while this is open
    const [{ committed, left }] = useState(() => refundState(order));
    // One per refund that is meant (docs/plan/RULES.md F8). The server keeps a
    // refusal with its key for a day, so after one the next try is a new refund.
    const [key, setKey] = useState(() => newIdempotencyKey());
    const [created, setCreated] = useState<schemas.Refund>();
    // Sent without learning what came of it: only the same thing may be sent
    // again, or the customer could be refunded twice
    const [unsure, setUnsure] = useState(false);
    const request = useRequestRefund(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const money = (amount: number) => formatMoney(amount, order.currency);

    const { register, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({
            amount: z.string().transform((text, ctx) => {
                const amount = parseMoneyInput(text);
                if (amount && amount <= left) return amount;
                ctx.addIssue({ code: "custom", message: amount ? `At most ${money(left)} is left` : "Enter an amount, like 4.50" });
                return z.NEVER;
            }),
            reason: z.string().trim().min(5, "Use at least 5 characters").max(500),
        })),
        defaultValues: { amount: asInput(left), reason: "" },
    });
    const send = handleSubmit((body) => submit(async () => {
        try {
            setCreated(await request.mutateAsync({ orderUuid: order.uuid, ...body, idempotencyKey: key }));
            setUnsure(false);
            onUnsure(false);
        } catch (failure) {
            const open = !refused(failure);
            setUnsure(open);
            onUnsure(open);
            if (!open) setKey(newIdempotencyKey());
            throw failure;
        }
    }));

    if (created) {
        return (
            <>
                <p role="status">Refund of {money(created.amount)} requested.</p>
                <NextStep refund={created} store={store} />
            </>
        );
    }
    return (
        <form noValidate onSubmit={send} className="grid gap-4">
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1 text-sm">
                <dt>Already refunded or on its way</dt><dd className="tabular-nums">{money(committed)}</dd>
                <dt>Left to refund</dt><dd className="tabular-nums">{money(left)}</dd>
            </dl>
            <FormError error={error} secondsLeft={secondsLeft} />
            {unsure && <p className="text-sm">We don't know whether the refund was made. Trying again is safe: it can't be made twice.</p>}
            <Field label={`Amount (${order.currency})`} inputMode="decimal" readOnly={unsure} error={errors.amount?.message} {...register("amount")} />
            <Field label="Reason" maxLength={500} readOnly={unsure} error={errors.reason?.message} {...register("reason")} />
            <Button type="submit" disabled={blocked}>{unsure ? "Try again" : "Request refund"}</Button>
        </form>
    );
}
