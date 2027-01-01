import { type ReactNode, useState } from "react";
import { Link, Navigate, useNavigate, useSearchParams } from "react-router";
import { useAccount } from "@/app/session";
import { SignedInFooter } from "@/app/shell";
import { FormError } from "@/components/form-error";
import { Page } from "@/components/page";
import { Button } from "@/components/ui/button";
import { SetupChecklist } from "./checklist";
import { BusinessStep, PlanStep, StoreStep } from "./first-steps";
import { HoursStep } from "./hours-step";
import { ItemsStep } from "./items-step";
import { currentStep, reopened, type Skipped, type Step, STEPS } from "./steps";
import { TaxStep } from "./tax-step";
import { useOnboardingState } from "./use-onboarding";

const TITLES: Record<Step, string> = {
    business: "Tell us about your business",
    plan: "Choose a plan",
    store: "Add your store",
    hours: "When are you open?",
    tax: "Tax and service charge",
    items: "Add your first items",
    done: "Your store is set up",
};

function Progress({ step }: { step: Step }) {
    const at = STEPS.findIndex(({ id }) => id === step);
    return (
        <ol aria-label="Steps" className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
            {STEPS.map(({ id, name }, i) => (
                <li key={id} aria-current={id === step ? "step" : undefined} className="aria-[current]:font-semibold aria-[current]:text-foreground">
                    {name}{i < at && <span> ✓</span>}
                </li>
            ))}
        </ol>
    );
}

export function OnboardingPage() {
    const account = useAccount();
    const { membership, storeUuid, facts, error, retry } = useOnboardingState();
    const [skipped, setSkipped] = useState<Skipped>({});
    const [query] = useSearchParams();
    const navigate = useNavigate();

    // For owners, and for who has no business yet. A suspended one has a page
    // of its own.
    if (account.memberships.length > 0 && !(membership?.isOwner && membership.tenant.status === "ACTIVE")) return <Navigate to="/" replace />;
    if (!facts) {
        return (
            <Page title="Set up your business" wide>
                {error ? <><FormError error={error} /><Button onClick={retry}>Try again</Button></> : <p role="status">Loading…</p>}
                <SignedInFooter />
            </Page>
        );
    }

    const step = reopened(query.get("step"), facts) ?? currentStep(facts, skipped);
    // A reopened step is done with; without it the address says nothing
    const next = (also: Skipped = {}) => {
        setSkipped({ ...skipped, ...also });
        void navigate("/onboarding", { replace: true });
    };
    const body: Record<Step, () => ReactNode> = {
        business: () => <BusinessStep />,
        plan: () => <PlanStep />,
        store: () => <StoreStep businessName={membership?.tenant.name ?? ""} />,
        hours: () => storeUuid && <HoursStep storeUuid={storeUuid} onSaved={next} onSkip={() => next({ hours: true })} />,
        tax: () => storeUuid && <TaxStep storeUuid={storeUuid} confirmed={facts.pricingConfirmed} onSaved={next} />,
        items: () => storeUuid && <ItemsStep storeUuid={storeUuid} resuming={facts.sampleUnfinished} onSaved={next} onLeaveRest={() => next({ sample: true })} />,
        done: () => (
            <>
                {facts.hasHours ? <p>You can take orders during your opening hours.</p> : <p>Your store counts as closed until you set its opening hours.</p>}
                <SetupChecklist dismissible={false} />
                <Button asChild><Link to="/overview">Go to your home page</Link></Button>
            </>
        ),
    };
    // Keyed: each step is a page of its own, whose heading takes the focus
    return (
        <Page key={step} title={TITLES[step]} wide>
            <Progress step={step} />
            {body[step]()}
            {membership && step !== "done" && <Link to="/overview" className="text-sm underline">Finish later</Link>}
            <SignedInFooter />
        </Page>
    );
}

// Where the owner of a single store starts: in the wizard until it sells
// something, then on the home page
export function OwnerStart() {
    const { facts, error } = useOnboardingState();
    if (error) return <Navigate to="/overview" replace />;
    if (!facts) return <div role="status" className="grid min-h-dvh place-items-center text-muted-foreground">Loading…</div>;
    return <Navigate to={facts.hasProduct ? "/overview" : "/onboarding"} replace />;
}
