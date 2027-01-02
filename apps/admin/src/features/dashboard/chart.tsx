import { type KeyboardEvent, type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { type Column, download, toCsv } from "./csv";

// A chart, the same as a table, and as a file
export function ChartCard<T>({ title, note, file, columns, rows, empty, children }: { title: string; note?: string; file: string; columns: Column<T>[]; rows: T[]; empty: string; children: ReactNode }) {
    const id = useId();
    const [asTable, setAsTable] = useState(false);
    return (
        <section aria-labelledby={id} className="grid min-w-0 content-start gap-3 rounded-lg border bg-card p-4">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <h2 id={id} className="mr-auto font-medium">{title}</h2>
                {rows.length > 0 && (
                    <>
                        <Button variant="link" onClick={() => setAsTable(!asTable)}>{asTable ? "Show as chart" : "Show as table"}</Button>
                        <Button variant="link" onClick={() => download(file, toCsv(columns, rows))}>Download CSV</Button>
                    </>
                )}
            </div>
            {note && <p className="text-sm text-muted-foreground">{note}</p>}
            {rows.length === 0 ? <p className="text-sm">{empty}</p> : asTable ? <Table columns={columns} rows={rows} /> : children}
        </section>
    );
}

function Table<T>({ columns, rows }: { columns: Column<T>[]; rows: T[] }) {
    const side = (number?: boolean) => `px-2 py-1.5 font-normal ${number ? "text-right tabular-nums" : "text-left"}`;
    return (
        <div className="max-h-96 overflow-auto">
            <table className="w-full text-sm">
                <thead><tr className="border-b">{columns.map(({ name, number }) => <th key={name} scope="col" className={side(number)}>{name}</th>)}</tr></thead>
                <tbody>{rows.map((row, i) => <tr key={i} className="border-b">{columns.map(({ name, number, show }) => <td key={name} className={side(number)}>{show(row)}</td>)}</tr>)}</tbody>
            </table>
        </div>
    );
}

// Round steps of 1, 2 or 5 times a power of ten, zero always among them
export function ticksFor(values: number[], smallest = 1): number[] {
    const low = Math.min(0, ...values), high = Math.max(0, ...values);
    const rough = Math.max((high - low) / 4, smallest);
    const power = 10 ** Math.floor(Math.log10(rough));
    const step = [1, 2, 5, 10].map((n) => n * power).find((n) => n >= rough) ?? rough;
    const first = Math.floor(low / step), last = Math.max(Math.ceil(high / step), first + 1);
    return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

export type Point = { label: string; value: number; detail: string };
type ColumnsProps = { name: string; x: string; y: string; points: Point[]; format: (value: number) => string; smallest?: number; labelEvery: number };

// Columns over time. Pointing at one, or the arrow keys, says what it is.
export function Columns({ name, x, y, points, format, smallest, labelEvery }: ColumnsProps) {
    const [at, setAt] = useState<number>();
    const ticks = ticksFor(points.map(({ value }) => value), smallest);
    const low = ticks[0]!, span = ticks.at(-1)! - low;
    const up = (value: number) => ((value - low) / span) * 100;
    const shown = at === undefined ? undefined : points[at];
    const move = (event: KeyboardEvent) => {
        const by = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
        if (!by) return;
        event.preventDefault();
        setAt(Math.min(points.length - 1, Math.max(0, at === undefined ? 0 : at + by)));
    };
    return (
        <figure className="grid gap-1 text-xs text-muted-foreground">
            <div className="flex min-h-5 flex-wrap justify-between gap-2">
                <span>{y}</span>
                <span role="status">{shown && <><strong className="text-sm text-foreground">{format(shown.value)}</strong> {shown.label}{shown.detail && ` · ${shown.detail}`}</>}</span>
            </div>
            <div className="flex gap-2">
                <div aria-hidden className="relative h-48 text-right tabular-nums">
                    {/* As wide as the widest, which the placed ones don't make it */}
                    <div className="invisible grid h-0 overflow-hidden">{ticks.map((tick) => <span key={tick}>{format(tick)}</span>)}</div>
                    {ticks.map((tick) => <span key={tick} className="absolute right-0 translate-y-1/2 leading-none" style={{ bottom: `${up(tick)}%` }}>{format(tick)}</span>)}
                </div>
                <div className="min-w-0 flex-1">
                    <div role="group" aria-label={`${name}, a chart. Use the arrow keys, or show it as a table.`} tabIndex={0} onKeyDown={move} onBlur={() => setAt(undefined)} onPointerLeave={() => setAt(undefined)} className="relative flex h-48">
                        {ticks.map((tick) => <div key={tick} className={`absolute inset-x-0 border-t ${tick === 0 ? "border-input" : ""}`} style={{ bottom: `${up(tick)}%` }} />)}
                        {points.map(({ label, value }, i) => (
                            <div key={label} data-column={label} onPointerEnter={() => setAt(i)} onPointerDown={() => setAt(i)} className={`relative flex-1 ${i === at ? "bg-muted" : ""}`}>
                                <div className={`absolute inset-x-px mx-auto max-w-6 bg-primary ${value < 0 ? "rounded-b" : "rounded-t"}`} style={{ bottom: `${up(Math.min(value, 0))}%`, height: `${(Math.abs(value) / span) * 100}%` }} />
                            </div>
                        ))}
                    </div>
                    <div aria-hidden className="flex h-5 items-end">{points.map(({ label }, i) => <span key={label} className="relative flex-1">{i % labelEvery === 0 && <span className="absolute bottom-0 left-1/2 -translate-x-1/2 whitespace-nowrap">{label}</span>}</span>)}</div>
                </div>
            </div>
            <figcaption className="text-center">{x}</figcaption>
        </figure>
    );
}

// To compare, best first. Each bar says its value, so there is no scale.
export function Bars({ measure, points, format }: { measure: string; points: Array<{ key: string; label: string; value: number }>; format: (value: number) => string }) {
    const low = Math.min(0, ...points.map(({ value }) => value)), span = Math.max(0, ...points.map(({ value }) => value)) - low || 1;
    return (
        <figure className="grid gap-2 text-sm">
            <figcaption className="text-xs text-muted-foreground">{measure}</figcaption>
            <ul className="grid gap-2">
                {points.map(({ key, label, value }) => (
                    <li key={key} className="grid gap-0.5">
                        <span className="flex justify-between gap-3"><span className="min-w-0 break-words">{label}</span><span className="tabular-nums">{format(value)}</span></span>
                        <span aria-hidden className="relative h-2"><span className={`absolute inset-y-0 bg-primary ${value < 0 ? "rounded-l" : "rounded-r"}`} style={{ left: `${((Math.min(value, 0) - low) / span) * 100}%`, width: `${(Math.abs(value) / span) * 100}%` }} /></span>
                    </li>
                ))}
            </ul>
        </figure>
    );
}

export function Tile({ label, value, children }: { label: string; value: string; children?: ReactNode }) {
    return (
        <div role="group" aria-label={label} className="grid content-start gap-1 rounded-lg border bg-card p-4">
            <p className="text-sm text-muted-foreground">{label}</p>
            <p className="text-2xl font-semibold">{value}</p>
            {children && <p className="text-sm text-muted-foreground">{children}</p>}
        </div>
    );
}
