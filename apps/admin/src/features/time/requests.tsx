import { formatInStoreTz, formatMoney, parseMoneyInput, type schemas } from "@coffee-shop/api-client";
import { useAnswerRequest, useSignOffDrawer } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { useAccount, useReadOnly } from "@/app/session";
import type { Store } from "@/app/store-page";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

type Request = schemas.ApprovalRequest;
type CardProps = { request: Request; store: Store };

const usd = (amount: number) => formatMoney(amount, "USD");

const TYPES: Record<string, string> = {
    LATE_CLOCK_IN: "Late clock-in", MISSED_CLOCK_OUT: "Missed clock-out", CASH_VARIANCE: "Cash drawer doesn't add up", TEMP_PERMISSION: "Extra permission for a while",
    REFUND: "Refund", VOID: "Void", TIME_OFF: "Time off", SCHEDULE_CHANGE: "Schedule change",
};

export function Requests({ store, requests }: { store: Store; requests: Request[] }) {
    return (
        <section aria-label="Other requests" className="grid gap-3">
            <h2 className="font-medium">Other requests</h2>
            {requests.length === 0 ? <p>No other requests are waiting.</p> : <ul className="grid gap-3">{requests.map((request) => <Card key={request.uuid} request={request} store={store} />)}</ul>}
        </section>
    );
}

function Card({ request, store }: CardProps) {
    const { approvalType, requester, createdAt, requestData } = request;
    const uncounted = approvalType === "CASH_VARIANCE" && requestData.actualCash == null;
    return (
        <li className="grid justify-items-start gap-3 rounded-lg border bg-card p-4 text-sm">
            <p><strong>{uncounted ? "Cash drawer closed without a count" : TYPES[approvalType] ?? approvalType}</strong></p>
            <p className="text-muted-foreground">{requester.firstName} {requester.lastName}, {formatInStoreTz(createdAt, store.timezone)}</p>
            {approvalType === "CASH_VARIANCE" ? <DrawerSignOff drawer={requestData} store={store} /> : <Answer request={request} store={store} />}
        </li>
    );
}

const ONLY_A_MANAGER = <p>A manager has to decide on this.</p>;
// The server does something with an approval of these. Of the others it would
// only note that they were approved, and nothing would be refunded or moved.
const WORKS = ["LATE_CLOCK_IN", "MISSED_CLOCK_OUT", "TEMP_PERMISSION"];

function Answer({ request: { uuid, approvalType, requestedBy, requestData }, store }: CardProps) {
    const { uuid: me } = useAccount();
    const readOnly = useReadOnly();
    const answer = useAnswerRequest(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const aboutHours = approvalType !== "TEMP_PERMISSION";
    const noHours = aboutHours && !requestData.timeEntryUuid;
    const give = (approve: boolean) => void submit(() => answer.mutateAsync({ requestUuid: uuid, approve }));
    if (!WORKS.includes(approvalType)) return <p>This kind of request can't be answered here.</p>;
    return (
        <>
            {requestData.permissionSlug && <p>{requestData.permissionSlug}{requestData.validUntilMinutes ? `, for ${requestData.validUntilMinutes} minutes` : ""}</p>}
            {requestData.reason && <p>{requestData.reason}</p>}
            {noHours && <p>The till recorded a clock-out{requestData.offlineTimestamp && ` at ${formatInStoreTz(requestData.offlineTimestamp, store.timezone)}`} while it was offline, but they weren't clocked in. No hours were added.</p>}
            <FormError error={error} secondsLeft={secondsLeft} />
            {readOnly ? null
                : requestedBy === me ? <p>This is yours, so someone else has to decide.</p>
                : !aboutHours && !store.managed ? ONLY_A_MANAGER
                : noHours ? <Button disabled={blocked} onClick={() => give(true)}>Seen it</Button>
                : (
                    <div className="flex gap-3">
                        <Button disabled={blocked} onClick={() => give(true)}>Approve</Button>
                        <Button variant="outline" disabled={blocked} onClick={() => give(false)}>Reject</Button>
                    </div>
                )}
        </>
    );
}

// There is no rejecting a count: that would take it off this list with the
// drawer still waiting
export function DrawerSignOff({ drawer: { drawerUuid, expectedCash, actualCash, variance }, store }: { drawer: Pick<Request["requestData"], "drawerUuid" | "expectedCash" | "actualCash" | "variance">; store: Store }) {
    const uncounted = actualCash == null;
    const readOnly = useReadOnly();
    const signOff = useSignOffDrawer(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(z.object({ cash: z.string().refine((text) => !uncounted || parseMoneyInput(text) !== null, "Enter an amount, like 120.50") })),
        defaultValues: { cash: "" },
    });
    return (
        <>
            <p>
                {expectedCash != null && `${usd(expectedCash)} should be in it.`}
                {actualCash != null && ` ${usd(actualCash)} was counted`}{variance != null && variance !== 0 && `, ${usd(Math.abs(variance))} too ${variance < 0 ? "little" : "much"}`}{actualCash != null && "."}
            </p>
            <FormError error={error} secondsLeft={secondsLeft} />
            {readOnly ? null : !store.managed || !drawerUuid ? ONLY_A_MANAGER : (
                <form noValidate className="grid justify-items-start gap-3" onSubmit={handleSubmit(({ cash }) => submit(() => signOff.mutateAsync({ drawerUuid, actualCash: uncounted ? parseMoneyInput(cash) ?? undefined : undefined })))}>
                    {uncounted && <Field label="Cash in the drawer (USD)" inputMode="decimal" autoComplete="off" hint="Count all of it, the starting cash included" error={errors.cash?.message} {...register("cash")} />}
                    <p>This closes the drawer with the difference on record. It can't be changed afterwards.</p>
                    <Button type="submit" disabled={blocked}>{uncounted ? "Save the count and close" : "Accept the difference"}</Button>
                </form>
            )}
        </>
    );
}
