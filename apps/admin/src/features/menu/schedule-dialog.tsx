import { useEffect, useState } from "react";
import { formatInStoreTz, isAvailableNow } from "@coffee-shop/api-client";
import { useSetSchedule } from "@coffee-shop/api-client/react";
import { DayOfWeek } from "@coffee-shop/shared-types";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { type Draft, problemOf, type Scheduled, splitAtMidnight, toDraft, toSchedule } from "./schedule";

type Props = { store: Store; of: { categoryUuid: string } | { productUuid: string }; item: Scheduled };

export function ScheduleDialog(props: Props) {
    const [open, setOpen] = useState(false);
    const [dirty, setDirty] = useState(false);
    const change = (next: boolean) => { setDirty(false); setOpen(next); };
    return (
        <Dialog drawer trigger="Schedule…" label={`Schedule of ${props.item.name}…`} title={`When ${props.item.name} is sold`} open={open} locked={dirty} onOpenChange={change}>
            <ScheduleForm {...props} onDirty={setDirty} onSaved={() => change(false)} />
        </Dialog>
    );
}

const [SUNDAY, ...REST] = Object.values(DayOfWeek);
const WEEK = [...REST, SUNDAY!];
const MAX_SLOTS = 10;

function ScheduleForm({ store: { uuid, name, timezone }, of, item, onDirty, onSaved }: Props & { onDirty: (dirty: boolean) => void; onSaved: () => void }) {
    const set = useSetSchedule(uuid, of);
    const { submit, error, blocked } = useSubmit();
    const [base] = useState({ item, draft: toDraft(item, timezone) });
    const [now] = useState(() => Date.now());
    const [draft, setDraft] = useState(base.draft);
    const change = (next: Partial<Draft>) => setDraft({ ...draft, ...next });
    const { days, slots, from, until } = draft;
    const setSlots = (i: number, ...to: Draft["slots"]) => change({ slots: slots.flatMap((slot, j) => (i === j ? to : [slot])) });

    const dirty = JSON.stringify(draft) !== JSON.stringify(base.draft);
    useEffect(() => onDirty(dirty), [dirty, onDirty]);
    const problem = problemOf(draft);
    const schedule = problem ? undefined : toSchedule(draft, base.item, timezone);
    const overtaken = JSON.stringify(toDraft(item, timezone)) !== JSON.stringify(base.draft) && !blocked;
    return (
        <form noValidate className="grid gap-4 text-sm" onSubmit={(event) => { event.preventDefault(); if (schedule) void submit(async () => { await set.mutateAsync(schedule); onSaved(); }); }}>
            {overtaken && <p role="status" className="rounded-md border p-3">Updated elsewhere while you had it open. Saving replaces that schedule with this one.</p>}
            <FormError error={error} />
            <p>Everything here is on {name}'s clock ({timezone}). Without a schedule it is sold whenever the store is open.</p>
            <fieldset className="grid gap-2">
                <legend className="mb-2 font-medium">Days</legend>
                {WEEK.map((day) => (
                    <label key={day} className="flex items-center gap-2"><input type="checkbox" checked={days.includes(day)} onChange={(event) => change({ days: event.target.checked ? [...days, day] : days.filter((other) => other !== day) })} /> {day[0] + day.slice(1).toLowerCase()}</label>
                ))}
                {days.length === 0 && <p className="text-muted-foreground">None ticked: every day.</p>}
            </fieldset>
            <fieldset className="grid gap-3">
                <legend className="mb-2 font-medium">Times</legend>
                {slots.length === 0 && <p className="text-muted-foreground">All day.</p>}
                {slots.map((slot, i) => (
                    <div key={i} role="group" aria-label={`Slot ${i + 1}`} className="grid gap-2">
                        <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                            <Field label="From" type="time" value={slot.start} onChange={(event) => setSlots(i, { ...slot, start: event.target.value })} />
                            <Field label="Until" type="time" value={slot.end} onChange={(event) => setSlots(i, { ...slot, end: event.target.value })} />
                            <Button variant="outline" aria-label={`Remove slot ${i + 1}`} onClick={() => setSlots(i)}>×</Button>
                        </div>
                        {slot.end && slot.start > slot.end && (
                            <Button variant="outline" className="h-auto py-2 whitespace-normal" onClick={() => setSlots(i, ...splitAtMidnight(slot))}>
                                Past midnight: split into {splitAtMidnight(slot).map(({ start, end }) => `${start}–${end}`).join(" and ")}
                            </Button>
                        )}
                    </div>
                ))}
                {days.length > 0 && slots.some(({ start }) => start === "00:00") && slots.some(({ end }) => end === "23:59") && (
                    <p>The part after midnight is sold early on the days ticked, not on the morning after them.</p>
                )}
                {slots.length < MAX_SLOTS && <Button variant="outline" onClick={() => change({ slots: [...slots, { start: "", end: "" }] })}>Add a time slot</Button>}
            </fieldset>
            <fieldset className="grid grid-cols-2 gap-3">
                <legend className="mb-2 font-medium">Only for a while</legend>
                <Field label="First day" type="date" value={from} onChange={(event) => change({ from: event.target.value })} />
                <Field label="Last day" type="date" value={until} onChange={(event) => change({ until: event.target.value })} />
            </fieldset>
            <p role="status">
                {schedule
                    ? <>Now, {formatInStoreTz(now, timezone, { weekday: "long", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}: <strong>{isAvailableNow(schedule, now, timezone) ? "within this schedule" : "outside this schedule"}</strong></>
                    : <span className="text-destructive">{problem}</span>}
            </p>
            <Button type="submit" disabled={blocked || !dirty || !schedule}>Save schedule</Button>
            <Button variant="outline" disabled={blocked} onClick={() => setDraft({ days: [], slots: [], from: "", until: "" })}>Clear it all</Button>
        </form>
    );
}
