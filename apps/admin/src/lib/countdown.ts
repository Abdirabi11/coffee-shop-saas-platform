import { useEffect, useState } from "react";

// Whole seconds until a moment (epoch ms); 0 when it has passed or is unset
export function useCountdown(until: number | undefined): number {
    const [now, setNow] = useState(Date.now);
    const left = until === undefined ? 0 : Math.max(0, Math.ceil((until - now) / 1000));
    const running = until !== undefined && until > now;
    useEffect(() => {
        if (!running) return;
        const timer = setInterval(() => setNow(Date.now()), 500);
        return () => clearInterval(timer);
    }, [running, until]);
    return left;
}
