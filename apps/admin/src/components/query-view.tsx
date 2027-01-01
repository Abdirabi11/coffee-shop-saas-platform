import type { ReactNode } from "react";
import { ApiError } from "@coffee-shop/api-client";
import type { UseQueryResult } from "@tanstack/react-query";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";

export const NoAccess = () => <p role="alert">You don't have access to this. Ask the business's owner if you need it.</p>;

// What a query has to show, in each of its states
export function QueryView<T>({ query, empty, children }: { query: UseQueryResult<T>; empty?: string; children: (data: T) => ReactNode }) {
    const { data, error, refetch } = query;
    // Also when there is older data: it is no longer theirs to see
    if (error instanceof ApiError && error.status === 403) return <NoAccess />;
    const retry = <Button variant="outline" onClick={() => void refetch()}>Try again</Button>;
    if (data === undefined) return error ? <div className="grid justify-items-start gap-3"><FormError error={error} />{retry}</div> : <p role="status">Loading…</p>;
    return (
        <>
            {error && <p role="status" className="text-sm text-muted-foreground">Couldn't refresh this, so it may be out of date. {retry}</p>}
            {empty && Array.isArray(data) && data.length === 0 ? <p>{empty}</p> : children(data)}
        </>
    );
}
