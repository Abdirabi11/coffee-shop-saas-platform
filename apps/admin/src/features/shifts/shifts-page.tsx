import { useState } from "react";
import { type schemas, storeClock } from "@coffee-shop/api-client";
import { useShiftCoverage, useShifts, useStaffAt } from "@coffee-shop/api-client/react";
import { useSearchParams } from "react-router";
import { useReadOnly } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { roleLabel } from "@/features/staff/labels";
import { CopyLastWeek } from "./copy-week";
import { AddShift, EditShift, type Worker } from "./shift-dialog";
import { addDays, dayName, daysLater, hoursIn, mondayFrom, weekOf } from "./week";

export const ShiftsPage = () => <StoreContent title="Shifts">{(store) => <Week store={store} />}</StoreContent>;

function Week({ store }: { store: Store }) {
    const [params, setParams] = useSearchParams();
    const monday = mondayFrom(params.get("week"), store.timezone);
    const days = weekOf(monday);
    const go = (week: string) => setParams({ week });
    return (
        <>
            <div className="flex flex-wrap items-center gap-3">
                <Button variant="outline" onClick={() => go(addDays(monday, -7))}>Week before</Button>
                <h2 className="font-medium">{dayName(monday)} to {dayName(days[6]!, { day: "numeric", month: "short", year: "numeric" })}</h2>
                <Button variant="outline" onClick={() => go(addDays(monday, 7))}>Week after</Button>
                <Button variant="link" onClick={() => setParams({})}>This week</Button>
                {store.managed && <CopyLastWeek key={monday} store={store} monday={monday} />}
            </div>
            <p className="text-sm text-muted-foreground">Times are {store.name}'s ({store.timezone}). A shift is listed on the day it starts.</p>
            {/* Keyed: what is open in one week isn't in the next */}
            <Grid key={monday} store={store} days={days} />
        </>
    );
}

function Grid({ store, days }: { store: Store; days: string[] }) {
    const staff = useStaffAt([store.uuid]);
    return (
        <QueryView query={useShifts(store.uuid, days)}>
            {(byDay) => <QueryView query={staff}>{([here]) => <Table store={store} days={days} byDay={byDay} people={here?.people ?? []} />}</QueryView>}
        </QueryView>
    );
}

function Table({ store, days, byDay, people }: { store: Store; days: string[]; byDay: schemas.Shift[][]; people: Array<{ userUuid: string; firstName: string; lastName: string; role: string }> }) {
    const [today] = useState(() => storeClock(Date.now(), store.timezone).date);
    // Whoever has left may still have shifts in an older week
    const working = new Set(people.map(({ userUuid }) => userUuid));
    const workers = new Map<string, Worker>([...people, ...byDay.flat().filter(({ userUuid }) => !working.has(userUuid))].map(({ userUuid, firstName, lastName, role }) => [userUuid, { userUuid, name: `${firstName} ${lastName}`, role }]));
    if (workers.size === 0) return <p>Add staff first, then plan their shifts.</p>;
    return (
        <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
                <thead>
                    <tr className="border-b align-bottom">
                        <th scope="col" className="p-2 font-medium">Name</th>
                        {days.map((date) => (
                            <th key={date} scope="col" aria-current={date === today ? "date" : undefined} className="p-2 font-medium aria-[current=date]:underline">
                                {dayName(date)}{hoursIn(date, store.timezone) !== 24 && <span className="block text-xs font-normal">Clocks change: {hoursIn(date, store.timezone)} hours</span>}
                            </th>
                        ))}
                    </tr>
                </thead>
                <tbody>
                    {[...workers.values()].map((worker) => (
                        <tr key={worker.userUuid} className="border-b align-top">
                            <th scope="row" className="p-2 font-normal">{worker.name}<span className="block text-xs text-muted-foreground">{working.has(worker.userUuid) ? roleLabel(worker.role) : "No longer works here"}</span></th>
                            {days.map((date, i) => (
                                <td key={date} className="p-2">
                                    <div className="grid justify-items-start gap-1">
                                        {byDay[i]!.filter(({ userUuid }) => userUuid === worker.userUuid).map((shift) => <Entry key={shift.uuid} store={store} worker={worker} shift={shift} />)}
                                        {store.managed && working.has(worker.userUuid) && <AddShift store={store} worker={worker} date={date} />}
                                    </div>
                                </td>
                            ))}
                        </tr>
                    ))}
                </tbody>
                <Coverage store={store} days={days} />
            </table>
        </div>
    );
}

const STATUSES: Record<string, string> = { IN_PROGRESS: "Started", COMPLETED: "Done", NO_SHOW: "Didn't come" };

function Entry({ store, worker, shift }: { store: Store; worker: Worker; shift: schemas.Shift }) {
    const readOnly = useReadOnly();
    const clock = (instant: string) => storeClock(instant, store.timezone).time;
    const later = daysLater(shift, store.timezone);
    const text = `${clock(shift.scheduledStart)}–${clock(shift.scheduledEnd)}${later > 0 ? ` +${later}` : ""}`;
    return (
        <div>
            {store.managed && !readOnly && shift.status === "SCHEDULED" ? <EditShift store={store} worker={worker} shift={shift} text={text} /> : <span>{text}</span>}
            {(shift.role !== worker.role || shift.status !== "SCHEDULED") && (
                <span className="block text-xs text-muted-foreground">{[shift.role !== worker.role && roleLabel(shift.role), shift.status !== "SCHEDULED" && (STATUSES[shift.status] ?? shift.status)].filter(Boolean).join(" · ")}</span>
            )}
        </div>
    );
}

const PARTS = [["morning", "Start 06:00 to 14:00"], ["afternoon", "Start 14:00 to 22:00"], ["evening", "Start 22:00 to 06:00"]] as const;

// The server's count, by when shifts start: not how many are there at a time
function Coverage({ store, days }: { store: Store; days: string[] }) {
    const { data, error } = useShiftCoverage(store.uuid, days);
    return (
        <tfoot>
            {PARTS.map(([part, name]) => (
                <tr key={part}>
                    <th scope="row" className="p-2 text-xs font-normal text-muted-foreground">{name}</th>
                    {days.map((date, i) => <td key={date} className="p-2">{data ? data[i]![part] : error ? "?" : "…"}</td>)}
                </tr>
            ))}
            {error && <tr><td colSpan={8} role="status" className="p-2 text-sm">Couldn't load how many start when{data ? ", so these may be out of date" : ""}.</td></tr>}
        </tfoot>
    );
}
