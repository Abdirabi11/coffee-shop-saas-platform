import { useState } from "react";
import { schemas } from "@coffee-shop/api-client";
import { useAbandonWebhook, useFailedWebhooks, useRetryWebhook } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { useSearchParams } from "react-router";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { cell, Pages } from "./list-parts";

type Notice = schemas.FailedWebhook;
const STATUSES: Record<(typeof schemas.WEBHOOK_STATUSES)[number], string> = { FAILED: "Failed", RETRYING: "Being tried", RESOLVED: "Processed", ABANDONED: "Given up" };
const SHOW = [["FAILED", "Failed"], ["RETRYING", "Being tried"], ["RESOLVED", "Processed since"], ["ABANDONED", "Given up"], ["all", "All"]] as const;
const PROVIDERS: Record<string, string> = { stripe: "Stripe", evc_plus: "EVC Plus" };
const nameOf = ({ provider, eventType }: Notice) => `${PROVIDERS[provider.toLowerCase()] ?? provider} ${eventType}`;
// Many are of the same type
const fullNameOf = (notice: Notice) => `${nameOf(notice)} (${notice.eventUuid})`;
// The server answers the same to whatever went wrong, and keeps the reason with the notice
const AGAIN = "It failed again. What went wrong is listed with it.";
const MESSAGES = { INTERNAL_SERVER_ERROR: AGAIN, INTERNAL_ERROR: AGAIN };

export function WebhooksPage() {
    const [params, setParams] = useSearchParams();
    const offset = Math.max(0, Math.trunc(Number(params.get("from")) || 0));
    const [show] = SHOW.find(([value]) => value === params.get("show")) ?? SHOW[0];
    const notices = useFailedWebhooks({ offset, ...(show !== "all" && { status: show }) });
    // Here, because a notice that went through leaves the list
    const [done, setDone] = useState("");
    return (
        <Content title="Payment notices">
            <p className="max-w-prose text-sm text-muted-foreground">Stripe and EVC Plus tell the platform when a customer's payment went through or was refunded. These are the notices that couldn't be processed, so an order may still look unpaid.</p>
            <div className="max-w-60"><Select label="Show" options={SHOW} value={show} onChange={(event) => { setDone(""); setParams({ show: event.target.value }); }} /></div>
            <p role="status" className="text-sm empty:hidden">{done}</p>
            <QueryView query={notices}>
                {({ data, meta }) => data.length === 0 ? <p>{offset > 0 ? "There are no more." : show === "FAILED" ? "None are waiting." : "None."}</p> : (
                    <>
                        <div className="overflow-x-auto rounded-lg border bg-card">
                            <table className="w-full text-sm">
                                <thead><tr>{["Notice", "Received", "Tries", "Status", "What to do"].map((name) => <th key={name} scope="col" className={cell}>{name}</th>)}</tr></thead>
                                <tbody>{data.map((notice) => <Row key={notice.uuid} notice={notice} onDone={setDone} onFailed={() => void notices.refetch()} />)}</tbody>
                            </table>
                        </div>
                        <Pages total={meta.total} offset={offset} hasMore={meta.page < meta.pages} onMove={(from) => setParams({ show, ...(from > 0 && { from: String(from) }) })} />
                    </>
                )}
            </QueryView>
        </Content>
    );
}

function Row({ notice, onDone, onFailed }: { notice: Notice; onDone: (done: string) => void; onFailed: () => void }) {
    const { uuid, eventUuid, errorMessage, attemptCount, status, createdAt } = notice;
    const retry = useRetryWebhook(uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const again = () => submit(async () => {
        onDone("");
        try {
            await retry.mutateAsync();
            onDone(`${fullNameOf(notice)} was processed.`);
        } catch (failure) {
            onFailed();
            throw failure;
        }
    });
    return (
        <tr>
            <th scope="row" className={`${cell} font-normal`}>{nameOf(notice)}<br /><span className="break-all text-muted-foreground">{eventUuid}</span></th>
            <td className={cell}>{new Date(createdAt).toLocaleString()}</td>
            <td className={`${cell} tabular-nums`}>{attemptCount}</td>
            <td className={cell}><strong>{STATUSES[status as keyof typeof STATUSES] ?? status}</strong>{status !== "RESOLVED" && <span className="block max-w-80 break-words text-muted-foreground">{errorMessage}</span>}</td>
            <td className={cell}>
                {(status === "FAILED" || status === "ABANDONED") && (
                    <div className="grid justify-items-start gap-2">
                        <FormError error={error} secondsLeft={secondsLeft} messages={MESSAGES} />
                        <div className="flex flex-wrap gap-2">
                            <Button variant="outline" aria-label={`Try ${fullNameOf(notice)} again`} disabled={blocked} onClick={() => void again()}>{blocked ? "Trying…" : "Try again"}</Button>
                            {status === "FAILED" && <GiveUp notice={notice} />}
                        </div>
                    </div>
                )}
            </td>
        </tr>
    );
}

function GiveUp({ notice }: { notice: Notice }) {
    const [open, setOpen] = useState(false);
    const abandon = useAbandonWebhook(notice.uuid);
    const { submit, clear, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, reset, formState: { errors } } = useForm({ resolver: zodResolver(schemas.reasonBody), defaultValues: { reason: "" } });
    const save = handleSubmit((body) => submit(() => abandon.mutateAsync(body)));
    return (
        <Dialog trigger="Give up…" label={`Give up on ${fullNameOf(notice)}`} title="Give up on this notice?" open={open} locked={blocked} onOpenChange={(next) => { setOpen(next); reset(); clear(); }}>
            <p className="text-sm">{fullNameOf(notice)}. It leaves the list of failed ones, and the order or refund it is about stays as it is. Your reason replaces the error that is kept with it. You can still try it again later.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={save} className="grid gap-4">
                <Field label="Why" autoComplete="off" error={errors.reason?.message} {...register("reason")} />
                <Button type="submit" disabled={blocked}>Give up on it</Button>
            </form>
        </Dialog>
    );
}
