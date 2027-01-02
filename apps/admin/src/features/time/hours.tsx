import { useState } from "react";
import { formatInStoreTz, type schemas } from "@coffee-shop/api-client";
import { useApproveHours } from "@coffee-shop/api-client/react";
import { useAccount, useReadOnly } from "@/app/session";
import type { Store } from "@/app/store-page";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/errors";
import { useSubmit } from "@/lib/use-submit";

type Entry = schemas.PendingHours;

const LATE_MS = 5 * 60_000;
// The server writes instants into its reasons as they are
const inStoreTime = (text: string, timezone: string) =>
    text.replace(/\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z/g, (instant) => formatInStoreTz(instant, timezone));
const duration = (hours: number) => {
    const minutes = Math.round(hours * 60);
    return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
};

export function Hours({ store, hours, requests }: { store: Store; hours: { entries: Entry[]; total: number }; requests: schemas.ApprovalRequest[] }) {
    const { uuid: me } = useAccount();
    const readOnly = useReadOnly();
    const approve = useApproveHours(store.uuid);
    const { submit, error, blocked } = useSubmit();
    const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
    // Kept apart from the list, which those that worked have left
    const [results, setResults] = useState<Array<{ uuid: string; label: string; error?: unknown }>>([]);
    const at = (instant: string) => formatInStoreTz(instant, store.timezone);
    const label = ({ user, clockInAt }: Entry) => `${user.firstName} ${user.lastName}, ${at(clockInAt)}`;
    const canApprove = ({ userUuid, clockOutAt }: Entry) => !readOnly && userUuid !== me && clockOutAt !== null;
    const open = hours.entries.filter(canApprove);
    const selected = open.filter(({ uuid }) => chosen.has(uuid));

    const send = () => submit(async () => {
        setResults([]);
        const outcomes = await approve.mutateAsync(selected.map(({ uuid }) => ({
            timeEntryUuid: uuid,
            requestUuids: requests.filter(({ requestData }) => requestData.timeEntryUuid === uuid).map((request) => request.uuid),
        })));
        setResults(outcomes.map(({ timeEntryUuid, error }, i) => ({ uuid: timeEntryUuid, label: label(selected[i]!), error })));
        setChosen(new Set());
    });
    const toggle = (uuid: string, on: boolean) => setChosen((before) => {
        const next = new Set(before);
        if (on) next.add(uuid);
        else next.delete(uuid);
        return next;
    });

    return (
        <section aria-label="Hours" className="grid gap-3">
            <h2 className="font-medium">Hours</h2>
            <p className="text-sm text-muted-foreground">Times are {store.name}'s. Hours can't be corrected here: leave what is wrong unapproved.</p>
            <FormError error={error} />
            {results.length > 0 && (
                <div role="status" aria-label="Results" className="rounded-md border p-3 text-sm">
                    <ul className="grid gap-1">
                        {results.map(({ uuid, label, error }) => <li key={uuid} className={error ? "text-destructive" : undefined}>{label}: {error ? `not approved. ${describeError(error).message}` : "approved"}</li>)}
                    </ul>
                </div>
            )}
            {hours.entries.length === 0 ? <p>No hours are waiting.</p> : (
                <>
                    {hours.total > hours.entries.length && <p className="text-sm">These are the oldest {hours.entries.length} of {hours.total}. The rest show as these are approved.</p>}
                    <div className="overflow-x-auto">
                        <table className="w-full text-left text-sm">
                            <thead>
                                <tr className="border-b">
                                    <th scope="col" className="p-2">
                                        {!readOnly && <input type="checkbox" aria-label="Choose all" disabled={blocked || open.length === 0} checked={open.length > 0 && selected.length === open.length} onChange={(event) => setChosen(new Set(event.target.checked ? open.map(({ uuid }) => uuid) : []))} />}
                                    </th>
                                    {["Name", "Clocked in", "Clocked out", "Breaks", "Worked", "Why it waits"].map((name) => <th key={name} scope="col" className="p-2 font-medium">{name}</th>)}
                                </tr>
                            </thead>
                            <tbody>
                                {hours.entries.map((entry) => {
                                    const { uuid, userUuid, user, clockInAt, clockOutAt, hoursWorked, breakEntries, approvalReason, conflictReason, syncedAt, shift } = entry;
                                    return (
                                        <tr key={uuid} className="border-b align-top">
                                            <td className="p-2">{canApprove(entry) && <input type="checkbox" aria-label={`Choose ${label(entry)}`} disabled={blocked} checked={chosen.has(uuid)} onChange={(event) => toggle(uuid, event.target.checked)} />}</td>
                                            <td className="p-2">{user.firstName} {user.lastName}{userUuid === me && <><br />Yours: someone else approves it</>}</td>
                                            <td className="p-2">{at(clockInAt)}{shift && <><br /><span className="text-muted-foreground">Shift {at(shift.scheduledStart)}</span></>}</td>
                                            <td className="p-2">{clockOutAt ? at(clockOutAt) : "Still clocked in"}{shift && <><br /><span className="text-muted-foreground">Shift {at(shift.scheduledEnd)}</span></>}</td>
                                            <td className="p-2">{breakEntries.length === 0 ? "None" : <ul>{breakEntries.map(({ uuid: id, breakStart, breakEnd, breakType }) => <li key={id}>{breakEnd ? `${Math.round((Date.parse(breakEnd) - Date.parse(breakStart)) / 60_000)} min` : "Not ended"}{breakType === "PAID" ? ", paid" : ""}</li>)}</ul>}</td>
                                            <td className="p-2">{hoursWorked === null ? "" : duration(hoursWorked)}</td>
                                            <td className="p-2">
                                                {[approvalReason, conflictReason].filter((why) => why !== null).map((why) => <p key={why}>{inStoreTime(why, store.timezone)}</p>)}
                                                {syncedAt && Date.parse(syncedAt) - Date.parse(clockInAt) > LATE_MS && <p><strong>Synced late</strong>, {at(syncedAt)}</p>}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                    {!readOnly && <div><Button disabled={blocked || selected.length === 0} onClick={() => void send()}>{blocked ? "Approving…" : `Approve ${selected.length} chosen`}</Button></div>}
                </>
            )}
        </section>
    );
}
