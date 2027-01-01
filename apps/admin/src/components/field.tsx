import { type ComponentProps, useId } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

// An input with its label and its error, tied together for screen readers.
// react-hook-form moves focus to the first invalid one.
export function Field({ label, error, hint, ...input }: ComponentProps<"input"> & { label: string; error?: string; hint?: string }) {
    const id = useId();
    const note = error ?? hint;
    return (
        <div className="grid gap-1.5">
            <Label htmlFor={id}>{label}</Label>
            <Input id={id} aria-invalid={!!error} aria-describedby={note ? `${id}-note` : undefined} {...input} />
            {note && <p id={`${id}-note`} className={error ? "text-sm text-destructive" : "text-sm text-muted-foreground"}>{note}</p>}
        </div>
    );
}
