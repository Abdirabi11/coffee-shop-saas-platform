import { type ReactNode, useState } from "react";
import { useInvitations, useMembers, useTenantUuid, useTerminals } from "@coffee-shop/api-client/react";
import { Link } from "react-router";
import { Button } from "@/components/ui/button";
import { currentStep } from "./steps";
import { useOnboardingState } from "./use-onboarding";

// Lasts until the page is reloaded: the server has nowhere to keep it, and
// what may go in localStorage is fixed
const dismissed = new Set<string>();

// On the owner's home page until all of it is done, or dismissed
export function SetupChecklist({ dismissible = true }: { dismissible?: boolean }) {
    const tenantUuid = useTenantUuid() ?? "";
    const [, redraw] = useState(0);
    const { membership, storeUuid, facts } = useOnboardingState();
    const settled = facts !== undefined && currentStep(facts) === "done";
    const invitations = useInvitations({ enabled: settled });
    const members = useMembers({ enabled: settled });
    const terminals = useTerminals(storeUuid ?? "", { enabled: settled });

    // An extra on the page: while it loads, or if it can't, it isn't there
    if (!facts || !membership || (dismissible && dismissed.has(tenantUuid))) return null;
    if (!settled) {
        return (
            <Frame>
                <p>Your business isn't set up yet.</p>
                <Link to="/onboarding" className="underline">Continue setting up</Link>
            </Frame>
        );
    }
    if (!invitations.data || !members.data || !terminals.data) return null;
    const rows: Array<{ name: string; done: boolean; to?: string }> = [
        { name: "Add items to your menu", done: facts.hasProduct, to: "/onboarding?step=items" },
        { name: "Set your opening hours", done: facts.hasHours, to: "/onboarding?step=hours" },
        { name: "Set your tax", done: facts.pricingConfirmed, to: "/onboarding?step=tax" },
        { name: "Invite your staff", done: invitations.data.length > 0 || members.data.length > 1, to: "/staff/add" },
        // Its page comes with the terminals
        { name: "Register a till", done: terminals.data.some(({ revokedAt }) => !revokedAt) },
    ];
    if (dismissible && rows.every(({ done }) => done)) return null;
    return (
        <Frame>
            <ul className="grid gap-2">
                {rows.map(({ name, done, to }) => (
                    <li key={name}>
                        <span aria-hidden>{done ? "✓" : "○"}</span>{" "}
                        {to ? <Link to={to} className="underline">{name}</Link> : name}{" "}
                        <span className="text-sm text-muted-foreground">{done ? "(done)" : to ? "(to do)" : "(coming soon)"}</span>
                    </li>
                ))}
            </ul>
            {dismissible && <Button variant="link" onClick={() => { dismissed.add(tenantUuid); redraw((n) => n + 1); }}>Hide this for now</Button>}
        </Frame>
    );
}

const Frame = ({ children }: { children: ReactNode }) => (
    <section aria-labelledby="setup-checklist" className="grid justify-items-start gap-3 rounded-lg border bg-card p-4">
        <h2 id="setup-checklist" className="font-medium">Finish setting up</h2>
        {children}
    </section>
);
