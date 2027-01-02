import { useState } from "react";
import { formatInStoreTz, type schemas } from "@coffee-shop/api-client";
import { useCreateShifts, useShifts } from "@coffee-shop/api-client/react";
import { StoreRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { describeError } from "@/lib/errors";
import { useSubmit } from "@/lib/use-submit";
import { addDays, aWeekLater, dayName, weekOf } from "./week";

export function CopyLastWeek({ store, monday }: { store: Store; monday: string }) {
    const [open, setOpen] = useState(false);
    const [locked, setLocked] = useState(false);
    return (
        <Dialog trigger="Copy last week…" title={`Copy last week into the week of ${dayName(monday)}`} open={open} locked={locked} onOpenChange={setOpen}>
            <Copy store={store} monday={monday} onBusy={setLocked} />
        </Dialog>
    );
}

function Copy({ store, monday, onBusy }: { store: Store; monday: string; onBusy: (busy: boolean) => void }) {
    return (
        <QueryView query={useShifts(store.uuid, weekOf(addDays(monday, -7)))}>
            {(days) => <Plan store={store} shifts={days.flat()} onBusy={onBusy} />}
        </QueryView>
    );
}

function Plan({ store, shifts, onBusy }: { store: Store; shifts: schemas.Shift[]; onBusy: (busy: boolean) => void }) {
    const create = useCreateShifts(store.uuid);
    const { submit, error, blocked } = useSubmit();
    const [results, setResults] = useState<Array<{ uuid: string; label: string; problem?: string }>>();
    const [now] = useState(() => Date.now());

    const planned = shifts.map((shift) => ({ shift, times: aWeekLater(shift, store.timezone) }));
    // This week's days that are over stay as they were
    const ahead = planned.filter(({ times }) => "problem" in times || times.start.getTime() > now);
    const past = planned.length - ahead.length;

    const copy = () => {
        onBusy(true);
        return submit(async () => {
            const ready = ahead.flatMap(({ shift, times }) => ("problem" in times ? [] : [{ uuid: shift.uuid, body: {
                userUuid: shift.userUuid, role: z.enum(StoreRole).safeParse(shift.role).data, scheduledStart: times.start.toISOString(), scheduledEnd: times.end.toISOString(),
                requiredBreaks: shift.requiredBreaks, breakDuration: shift.breakDuration,
            } }]));
            const errors = await create.mutateAsync(ready.map(({ body }) => body));
            setResults(ahead.map(({ shift, times }) => {
                const error = errors[ready.findIndex(({ uuid }) => uuid === shift.uuid)];
                return {
                    uuid: shift.uuid,
                    label: `${shift.firstName} ${shift.lastName}, ${"problem" in times ? `as on ${formatInStoreTz(shift.scheduledStart, store.timezone)}` : formatInStoreTz(times.start, store.timezone)}`,
                    problem: "problem" in times ? times.problem : error ? describeError(error).message : undefined,
                };
            }));
        }).finally(() => onBusy(false));
    };

    if (results) {
        const failed = results.filter(({ problem }) => problem);
        return (
            <div role="status" aria-label="Results" className="grid gap-2 text-sm">
                <p>{results.length - failed.length} of {results.length} copied.</p>
                <ul className="grid gap-1">{results.map(({ uuid, label, problem }) => <li key={uuid} className={problem ? "text-destructive" : undefined}>{label}: {problem ? `not copied. ${problem}` : "copied"}</li>)}</ul>
            </div>
        );
    }
    return (
        <div className="grid gap-3 text-sm">
            <FormError error={error} />
            {shifts.length === 0 ? <p>There were no shifts last week.</p> : <p>Each shift is added at the same time of day, for the same person. What is already planned stays. Notes aren't copied.</p>}
            {past > 0 && <p>{past} would already have started, so {past === 1 ? "it isn't" : "they aren't"} copied.</p>}
            {ahead.length > 0 && <Button disabled={blocked} onClick={() => void copy()}>{blocked ? "Copying…" : `Copy ${ahead.length} ${ahead.length === 1 ? "shift" : "shifts"}`}</Button>}
        </div>
    );
}
