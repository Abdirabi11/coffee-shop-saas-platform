import { formatMoney, type schemas } from "@coffee-shop/api-client";
import { useApproveRefund, useMarkCardRefunded, useOpenDrawers, usePayCashRefund, useRejectRefund } from "@coffee-shop/api-client/react";
import { type FormEvent, useState } from "react";
import { useAccount, useReadOnly } from "@/app/session";
import type { Store } from "@/app/store-page";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

type Props = { refund: schemas.Refund; store: Store };

// What has to happen now for the money to go back, and the means to do it
export function NextStep({ refund, store }: Props) {
    const readOnly = useReadOnly();
    const [done, setDone] = useState<string>();
    if (done) return <p role="status">{done}</p>;
    // The refund's status is listed above this
    if (readOnly && refund.nextAction !== "AUTOMATIC") return null;
    switch (refund.nextAction) {
        case "PAY_CASH": return <PayCash refund={refund} store={store} onDone={setDone} />;
        case "KEY_ON_TERMINAL": return store.managed
            ? <KeyOnTerminal refund={refund} store={store} onDone={setDone} />
            : <p>A manager has to key this refund on the card reader.</p>;
        case "AWAITING_APPROVAL": return <Decide refund={refund} store={store} onDone={setDone} />;
        case "AUTOMATIC": return <p>This goes back to the customer's card or phone by itself. There's nothing to do.</p>;
        case null: return null;
        default: return <p>This refund isn't finished.</p>;
    }
}

type StepProps = Props & { onDone: (message: string) => void };

function PayCash({ refund, store, onDone }: StepProps) {
    const pay = usePayCashRefund(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [chosen, setChosen] = useState("");
    const amount = formatMoney(refund.amount, refund.currency);
    return (
        <QueryView query={useOpenDrawers(store.uuid)}>
            {(drawers) => {
                if (drawers.length === 0) return <p>Pay {amount} in cash from a drawer. None is open now: open one at the till, then come back to this refund.</p>;
                const drawerUuid = drawers.some(({ uuid }) => uuid === chosen) ? chosen : drawers[0]!.uuid;
                return (
                    <form className="grid gap-3" onSubmit={async (event) => {
                        event.preventDefault();
                        if (await submit(async () => { await pay.mutateAsync({ refundUuid: refund.uuid, drawerUuid }); return true; })) onDone(`${amount} paid back in cash.`);
                    }}>
                        <p>Take {amount} out of a drawer and give it to the customer.</p>
                        <FormError error={error} secondsLeft={secondsLeft} />
                        <Select label="Drawer" value={drawerUuid} onChange={(event) => setChosen(event.target.value)} options={drawers.map(({ uuid, terminalId, drawerNumber, user }) =>
                            [uuid, [drawerNumber ?? terminalId ?? "Drawer", user && [user.firstName, user.lastName].filter(Boolean).join(" ")].filter(Boolean).join(", ")] as const)} />
                        <div><Button type="submit" disabled={blocked}>I paid {amount} in cash</Button></div>
                    </form>
                );
            }}
        </QueryView>
    );
}

function KeyOnTerminal({ refund, store, onDone }: StepProps) {
    const mark = useMarkCardRefunded(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const amount = formatMoney(refund.amount, refund.currency);
    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const reference = String(new FormData(event.currentTarget).get("reference")).trim();
        if (await submit(async () => { await mark.mutateAsync({ refundUuid: refund.uuid, terminalReference: reference || undefined }); return true; })) onDone(`${amount} paid back on the card reader.`);
    }
    return (
        <form onSubmit={save} className="grid gap-3">
            <p>Key a return of {amount} on the card reader first. Then confirm it here: we can't see the reader.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Field label="Reference from the reader" name="reference" maxLength={100} hint="Optional" />
            <div><Button type="submit" disabled={blocked}>The reader refunded {amount}</Button></div>
        </form>
    );
}

function Decide({ refund, store, onDone }: StepProps) {
    const { uuid: me } = useAccount();
    const approve = useApproveRefund(store.uuid);
    const reject = useRejectRefund(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [reason, setReason] = useState("");
    const [invalid, setInvalid] = useState(false);
    if (!store.managed) return <p>A manager has to approve this refund before it can be paid.</p>;

    const own = refund.requestedBy === me;
    async function turnDown(event: FormEvent) {
        event.preventDefault();
        setInvalid(reason.trim().length < 5);
        if (reason.trim().length < 5) return;
        if (await submit(() => reject.mutateAsync({ refundUuid: refund.uuid, reason: reason.trim() }))) onDone(own ? "Withdrawn." : "Rejected.");
    }
    return (
        <div className="grid gap-3">
            <p>{own ? "You requested this refund, so someone else has to approve it." : "This refund needs approval before it can be paid."}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            {!own && <div><Button disabled={blocked} onClick={async () => { if (await submit(() => approve.mutateAsync(refund.uuid))) onDone("Approved. It can be paid back now."); }}>Approve</Button></div>}
            <form noValidate onSubmit={turnDown} className="grid gap-3">
                <Field label={own ? "Why are you withdrawing it?" : "Why are you rejecting it?"} maxLength={500} value={reason} onChange={(event) => setReason(event.target.value)} error={invalid ? "Use at least 5 characters" : undefined} />
                <div><Button type="submit" variant="outline" disabled={blocked}>{own ? "Withdraw" : "Reject"}</Button></div>
            </form>
        </div>
    );
}
