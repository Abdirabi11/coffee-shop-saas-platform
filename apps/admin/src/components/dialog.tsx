import type { ReactNode } from "react";
import { Dialog as Radix } from "radix-ui";
import { useReadOnly } from "@/app/session";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// A button and the dialog it opens. The content starts afresh each time. While
// `locked`, closing takes its own button: a stray key or click doesn't do it.
// `drawer` puts it along the right edge.
// A dialog is taken to change something, so it isn't there for someone who is
// only viewing a business, unless it `reads`.
// `label` is for a trigger that says too little on its own, like "+".
export function Dialog({ trigger, label, triggerClass, drawer = false, reads = false, title, open, locked = false, onOpenChange, children }: {
    trigger: ReactNode; label?: string; triggerClass?: string; drawer?: boolean; reads?: boolean; title: string; open: boolean; locked?: boolean; onOpenChange: (open: boolean) => void; children: ReactNode;
}) {
    const hidden = useReadOnly() && !reads;
    const hold = (event: Event) => { if (locked) event.preventDefault(); };
    if (hidden) return null;
    return (
        <Radix.Root open={open} onOpenChange={onOpenChange}>
            <Radix.Trigger asChild><Button variant="outline" aria-label={label} className={triggerClass}>{trigger}</Button></Radix.Trigger>
            <Radix.Portal>
                <Radix.Overlay className="fixed inset-0 z-20 bg-black/40" />
                <Radix.Content
                    aria-describedby={undefined}
                    onEscapeKeyDown={hold}
                    onInteractOutside={hold}
                    className={cn(
                        "fixed z-30 grid w-[calc(100%-2rem)] max-w-md gap-4 overflow-y-auto border bg-card p-6",
                        drawer ? "inset-y-0 right-0 content-start" : "top-1/2 left-1/2 max-h-[90dvh] -translate-x-1/2 -translate-y-1/2 rounded-lg",
                    )}
                >
                    <Radix.Title className="text-lg font-semibold">{title}</Radix.Title>
                    {children}
                    <Radix.Close asChild><Button variant="outline">Close</Button></Radix.Close>
                </Radix.Content>
            </Radix.Portal>
        </Radix.Root>
    );
}
