import { useState } from "react";
import { type schemas, storeClock } from "@coffee-shop/api-client";
import { useCancelShift, useCreateShift, useUpdateShift } from "@coffee-shop/api-client/react";
import { StoreRole } from "@coffee-shop/shared-types";
import { z } from "zod";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { roleOptions } from "@/features/staff/labels";
import { useSubmit } from "@/lib/use-submit";
import { dayName, lengthOf, timesOn } from "./week";

export type Worker = { userUuid: string; name: string; role: string };

const LONG_DAY = { weekday: "long", day: "numeric", month: "long" } as const;
// Store manager is manager by another name; listed for whoever has it
const rolesFor = (current: string) => Object.values(StoreRole).filter((role) => role !== "STORE_MANAGER" || role === current);

export function AddShift({ store, worker, date }: { store: Store; worker: Worker; date: string }) {
    const [open, setOpen] = useState(false);
    const create = useCreateShift(store.uuid);
    const title = `Add a shift for ${worker.name}, ${dayName(date, LONG_DAY)}`;
    return (
        <Dialog trigger="+" label={title} triggerClass="h-7 px-2" title={title} open={open} onOpenChange={setOpen}>
            <Times store={store} date={date} role={worker.role} action="Add shift" save={async ({ times, role }) => {
                await create.mutateAsync({ userUuid: worker.userUuid, role, ...times });
                setOpen(false);
            }} />
        </Dialog>
    );
}

export function EditShift({ store, worker, shift, text }: { store: Store; worker: Worker; shift: schemas.Shift; text: string }) {
    const [open, setOpen] = useState(false);
    const update = useUpdateShift(store.uuid, shift.uuid);
    const { date, time: from } = storeClock(shift.scheduledStart, store.timezone);
    const { time: to } = storeClock(shift.scheduledEnd, store.timezone);
    return (
        <Dialog trigger={text} label={`${worker.name}, ${dayName(date, LONG_DAY)}, ${text}: change`} triggerClass="h-auto px-2 py-1" title={`${worker.name}, ${dayName(date, LONG_DAY)}`} open={open} onOpenChange={setOpen}>
            <Times store={store} date={date} from={from} to={to} role={shift.role} action="Save" save={async ({ times, role, moved }) => {
                // Only what changed: a start in the hour that comes twice
                // would otherwise move to the first one
                await update.mutateAsync({ ...(moved && times), ...(role !== shift.role && { role }) });
                setOpen(false);
            }} />
            <CancelShift store={store} shift={shift} onDone={() => setOpen(false)} />
        </Dialog>
    );
}

function CancelShift({ store, shift, onDone }: { store: Store; shift: schemas.Shift; onDone: () => void }) {
    const [sure, setSure] = useState(false);
    const cancel = useCancelShift(store.uuid, shift.uuid);
    const { submit, error, blocked } = useSubmit();
    return (
        <div className="grid gap-3 border-t pt-4 text-sm">
            <FormError error={error} />
            {sure
                ? <><p>It goes off the plan. There is no undo, but you can add it again.</p><Button disabled={blocked} onClick={() => void submit(async () => { await cancel.mutateAsync(); onDone(); })}>Yes, cancel the shift</Button></>
                : <Button variant="outline" onClick={() => setSure(true)}>Cancel this shift…</Button>}
        </div>
    );
}

type Save = (shift: { times: { scheduledStart: string; scheduledEnd: string }; role: StoreRole; moved: boolean }) => Promise<void>;

function Times({ store, date, from = "", to = "", role: current, action, save }: { store: Store; date: string; from?: string; to?: string; role: string; action: string; save: Save }) {
    const [start, setStart] = useState(from);
    const [end, setEnd] = useState(to);
    const [role, setRole] = useState(current);
    const [tried, setTried] = useState(false);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const times = timesOn(date, start, end, store.timezone);
    const problem = "problem" in times ? times.problem : undefined;
    const send = () => {
        setTried(true);
        const known = z.enum(StoreRole).safeParse(role);
        if ("problem" in times || !known.success) return;
        void submit(() => save({ times: { scheduledStart: times.start.toISOString(), scheduledEnd: times.end.toISOString() }, role: known.data, moved: start !== from || end !== to }));
    };
    return (
        <form noValidate className="grid gap-4" onSubmit={(event) => { event.preventDefault(); send(); }}>
            <FormError error={error} secondsLeft={secondsLeft} />
            <div className="grid grid-cols-2 gap-3">
                <Field label="From" type="time" value={start} onChange={(event) => setStart(event.target.value)} />
                <Field label="To" type="time" value={end} onChange={(event) => setEnd(event.target.value)} />
            </div>
            <p role="status" className="text-sm">
                {"problem" in times
                    ? (tried || (start && end)) && <span className="text-destructive">{problem}</span>
                    : `${lengthOf(times)}${end < start ? ", ending the next day" : ""}, in ${store.name}'s time`}
            </p>
            <Select label="Works as" options={roleOptions(rolesFor(current))} value={role} onChange={(event) => setRole(event.target.value)} />
            <Button type="submit" disabled={blocked}>{action}</Button>
        </form>
    );
}
