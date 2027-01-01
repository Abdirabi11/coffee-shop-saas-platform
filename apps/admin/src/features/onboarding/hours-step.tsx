import { useState } from "react";
import type { schemas } from "@coffee-shop/api-client";
import { useSetStoreHours, useStoreHours } from "@coffee-shop/api-client/react";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useSubmit } from "@/lib/use-submit";

type Day = { dayOfWeek: schemas.DayHours["dayOfWeek"]; openTime: string; closeTime: string; isClosed: boolean; is24Hours: boolean };

const title = (day: string) => day[0] + day.slice(1).toLowerCase();

export function dayProblem({ openTime, closeTime, isClosed, is24Hours }: Day): string | undefined {
    if (isClosed || is24Hours) return undefined;
    if (!openTime || !closeTime) return "Enter when it opens and closes";
    // Both are "HH:mm", so as text they sort as times
    if (openTime >= closeTime) return "It has to close later on the same day. For midnight, enter 23:59.";
    return undefined;
}

export function HoursStep({ storeUuid, onSaved, onSkip }: { storeUuid: string; onSaved: () => void; onSkip: () => void }) {
    return <QueryView query={useStoreHours(storeUuid)}>{(saved) => <HoursForm storeUuid={storeUuid} saved={saved} onSaved={onSaved} onSkip={onSkip} />}</QueryView>;
}

function HoursForm({ storeUuid, saved, onSaved, onSkip }: { storeUuid: string; saved: readonly schemas.DayHours[]; onSaved: () => void; onSkip: () => void }) {
    const set = useSetStoreHours(storeUuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [checked, setChecked] = useState(false);
    const [days, setDays] = useState<Day[]>(() => {
        const isNew = saved.every(({ isClosed }) => isClosed);
        return saved.map(({ dayOfWeek, openTime, closeTime, isClosed, is24Hours }) => ({
            dayOfWeek, openTime: openTime ?? "08:00", closeTime: closeTime ?? "17:00", isClosed: !isNew && isClosed, is24Hours,
        }));
    });
    const change = (dayOfWeek: string, changes: Partial<Day>) => setDays(days.map((day) => (day.dayOfWeek === dayOfWeek ? { ...day, ...changes } : day)));
    const allClosed = days.every(({ isClosed }) => isClosed);

    async function save() {
        setChecked(true);
        const wrong = days.find(dayProblem);
        if (wrong) return document.getElementById(`${wrong.dayOfWeek}-open`)?.focus();
        if (allClosed) return;
        const schedule = days.map(({ openTime, closeTime, ...day }) => {
            const timed = !day.isClosed && !day.is24Hours;
            return { ...day, openTime: timed ? openTime : null, closeTime: timed ? closeTime : null };
        });
        if (await submit(() => set.mutateAsync({ schedule }))) onSaved();
    }

    return (
        <>
            <p>
                Customers can order while the store is open, by the store's own clock. Opening and closing have to be on the same day, so
                hours past midnight can't be entered yet: close at 23:59, or choose 24 hours.
            </p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={(event) => { event.preventDefault(); void save(); }} className="grid gap-3">
                {days.map((day) => {
                    const { dayOfWeek, openTime, closeTime, isClosed, is24Hours } = day;
                    const name = title(dayOfWeek);
                    const problem = checked ? dayProblem(day) : undefined;
                    const noTimes = isClosed || is24Hours;
                    const note = problem && `${dayOfWeek}-note`;
                    return (
                        <fieldset key={dayOfWeek} className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b pb-3">
                            <legend className="float-left w-full font-medium sm:w-24">{name}</legend>
                            <Input id={`${dayOfWeek}-open`} type="time" aria-label={`${name} opens`} className="w-32" value={openTime} disabled={noTimes} aria-invalid={!!problem} aria-describedby={note} onChange={(e) => change(dayOfWeek, { openTime: e.target.value })} />
                            <Input type="time" aria-label={`${name} closes`} className="w-32" value={closeTime} disabled={noTimes} aria-invalid={!!problem} aria-describedby={note} onChange={(e) => change(dayOfWeek, { closeTime: e.target.value })} />
                            <label className="flex items-center gap-2 text-sm"><input type="checkbox" aria-label={`${name} closed`} checked={isClosed} onChange={(e) => change(dayOfWeek, { isClosed: e.target.checked, is24Hours: false })} /> Closed</label>
                            <label className="flex items-center gap-2 text-sm"><input type="checkbox" aria-label={`${name} 24 hours`} checked={is24Hours} onChange={(e) => change(dayOfWeek, { is24Hours: e.target.checked, isClosed: false })} /> 24 hours</label>
                            <Button variant="link" aria-label={`Copy ${name} to all days`} onClick={() => setDays(days.map((other) => ({ ...day, dayOfWeek: other.dayOfWeek })))}>Copy to all days</Button>
                            {problem && <p id={note} className="w-full text-sm text-destructive">{problem}</p>}
                        </fieldset>
                    );
                })}
                {checked && allClosed && <p role="alert" className="text-sm text-destructive">The store has to be open on at least one day. You can also set its hours later.</p>}
                <Button type="submit" disabled={blocked}>Save hours</Button>
            </form>
            <div>
                <Button variant="link" disabled={blocked} onClick={onSkip}>Set hours later</Button>
                <p className="text-sm text-muted-foreground">A store without hours counts as closed: it takes no orders until you set them.</p>
            </div>
        </>
    );
}
