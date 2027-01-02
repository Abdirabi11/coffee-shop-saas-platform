import { useEffect, useRef } from "react";
import { describeError } from "@/lib/errors";

// What went wrong with a request. Takes the focus, so it is read out and a
// keyboard user continues from there.
export function FormError({ error, secondsLeft = 0, messages }: { error: unknown; secondsLeft?: number; messages?: Record<string, string> }) {
    const box = useRef<HTMLDivElement>(null);
    useEffect(() => {
        if (error) box.current?.focus();
    }, [error]);
    if (!error) return null;

    const { message, requestId } = describeError(error, messages);
    return (
        <div ref={box} role="alert" tabIndex={-1} className="rounded-md border border-destructive p-3 text-sm text-destructive outline-none">
            <p>{message}</p>
            {/* Not announced every second */}
            {secondsLeft > 0 && <p aria-live="off">Try again in {formatWait(secondsLeft)}.</p>}
            {requestId && <p className="mt-1 text-xs">Reference: {requestId}</p>}
        </div>
    );
}

export const formatWait = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
