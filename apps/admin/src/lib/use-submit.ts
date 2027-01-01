import { useState } from "react";
import { ApiError } from "@coffee-shop/api-client";
import { useCountdown } from "@/lib/countdown";

// One request at a time, its error, and how long the server wants us to wait
export function useSubmit() {
    const [state, setState] = useState<{ busy: boolean; error?: unknown; retryAt?: number }>({ busy: false });
    const secondsLeft = useCountdown(state.retryAt);

    // Resolves to undefined if it failed
    async function submit<T>(work: () => Promise<T>): Promise<T | undefined> {
        setState({ busy: true });
        try {
            const result = await work();
            setState({ busy: false });
            return result;
        } catch (error) {
            const wait = error instanceof ApiError ? error.retryAfter : undefined;
            setState({ busy: false, error, retryAt: wait === undefined ? undefined : Date.now() + wait * 1000 });
            return undefined;
        }
    }
    return { submit, clear: () => setState({ busy: false }), error: state.error, secondsLeft, blocked: state.busy || secondsLeft > 0 };
}
