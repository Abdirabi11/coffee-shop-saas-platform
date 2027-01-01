import { useState } from "react";
import { formatWait } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useCountdown } from "./countdown";
import { useSubmit } from "./use-submit";

const RESEND_AFTER_MS = 30_000;

// "Send another code", for a page shown just after one was sent
export function useResend(send: () => Promise<void>) {
    const [allowedAt, setAllowedAt] = useState(() => Date.now() + RESEND_AFTER_MS);
    const ownWait = useCountdown(allowedAt);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const wait = Math.max(ownWait, secondsLeft);
    const again = () => submit(async () => {
        await send();
        setAllowedAt(Date.now() + RESEND_AFTER_MS);
    });
    return {
        error,
        secondsLeft,
        button: (
            <Button variant="outline" disabled={blocked || ownWait > 0} onClick={() => void again()}>
                {wait > 0 ? `Send another code in ${formatWait(wait)}` : "Send another code"}
            </Button>
        ),
    };
}
