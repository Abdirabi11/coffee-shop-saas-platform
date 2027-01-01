import { createContext, type ReactNode, useContext, useRef } from "react";
import { DropdownMenu } from "radix-ui";
import { Button } from "@/components/ui/button";

const Chosen = createContext<() => void>(() => {});

// A button with a menu of actions. After a choice the focus goes to the page
// it led to, not back to the button.
export function Menu({ label, children, trigger }: { label: string; trigger: ReactNode; children: ReactNode }) {
    const chosen = useRef(false);
    return (
        <DropdownMenu.Root modal={false}>
            <DropdownMenu.Trigger asChild>
                <Button variant="outline" aria-label={label}>{trigger} <span aria-hidden>▾</span></Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Portal>
                <DropdownMenu.Content
                    align="start"
                    sideOffset={4}
                    className="z-10 min-w-48 rounded-md border bg-card p-1 shadow-md"
                    onCloseAutoFocus={(event) => {
                        if (!chosen.current) return;
                        chosen.current = false;
                        event.preventDefault();
                        document.querySelector<HTMLElement>("main h1")?.focus();
                    }}
                >
                    <Chosen value={() => (chosen.current = true)}>{children}</Chosen>
                </DropdownMenu.Content>
            </DropdownMenu.Portal>
        </DropdownMenu.Root>
    );
}

export function MenuItem({ current = false, onSelect, children }: { current?: boolean; onSelect: () => void; children: ReactNode }) {
    const choose = useContext(Chosen);
    return (
        <DropdownMenu.Item
            aria-current={current || undefined}
            className="cursor-pointer rounded px-3 py-2 text-sm outline-none data-highlighted:bg-muted aria-[current]:font-semibold"
            onSelect={() => {
                choose();
                onSelect();
            }}
        >
            {children}
        </DropdownMenu.Item>
    );
}
