import { useState } from "react";
import { PLATFORM_PAGE } from "@coffee-shop/api-client/react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/field";

export const cell = "border-b px-3 py-2 text-left align-top";
export const day = (instant: string) => new Date(instant).toLocaleDateString(undefined, { dateStyle: "medium" });

// Searches when asked to, not with every letter: these lists cover the whole platform
export function Search({ label, hint, value, onSearch }: { label: string; hint: string; value: string; onSearch: (search: string) => void }) {
    const [typed, setTyped] = useState(value);
    return (
        <form role="search" className="flex items-start gap-2" onSubmit={(event) => { event.preventDefault(); onSearch(typed.trim()); }}>
            <Field label={label} hint={hint} maxLength={100} autoComplete="off" value={typed} onChange={(event) => setTyped(event.target.value)} />
            <Button type="submit" variant="outline" className="mt-6">Search</Button>
        </form>
    );
}

export function Pages({ total, offset, hasMore, onMove }: { total: number; offset: number; hasMore: boolean; onMove: (offset: number) => void }) {
    return (
        <nav aria-label="Pages" className="flex flex-wrap items-center gap-3 text-sm">
            <span>{offset + 1} to {Math.min(offset + PLATFORM_PAGE, total)} of {total.toLocaleString()}</span>
            <Button variant="outline" disabled={offset === 0} onClick={() => onMove(Math.max(0, offset - PLATFORM_PAGE))}>Previous</Button>
            <Button variant="outline" disabled={!hasMore} onClick={() => onMove(offset + PLATFORM_PAGE)}>Next</Button>
        </nav>
    );
}
