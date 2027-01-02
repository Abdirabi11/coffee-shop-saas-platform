import { useMaintenance, useSetMaintenance } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Content } from "@/components/page";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

const WORD = "maintenance";
const form = z.object({
    message: z.string().trim().max(500, "Use at most 500 characters"),
    reason: z.string().trim().max(500, "Use at most 500 characters"),
    confirm: z.string().trim().toLowerCase().refine((typed) => typed === WORD, `Type ${WORD} to confirm`),
});

export function MaintenancePage() {
    return (
        <Content title="Maintenance">
            <p className="max-w-prose">While maintenance is on, every business is locked out: tills, kitchens, ordering and this app. Platform admins can go on working, and payment notices from Stripe and EVC Plus still come in.</p>
            <QueryView query={useMaintenance()}>
                {({ enabled, message }) => (enabled ? <TurnOff message={message} /> : <TurnOn />)}
            </QueryView>
        </Content>
    );
}

function TurnOff({ message }: { message: string | null }) {
    const set = useSetMaintenance();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    return (
        <div className="grid max-w-md justify-items-start gap-4">
            <p><strong>Maintenance is on.</strong> {message ? <>People are told: “{message}”</> : "People are told that maintenance is going on."}</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Button disabled={blocked} onClick={() => void submit(() => set.mutateAsync({ enabled: false }))}>Turn maintenance off</Button>
        </div>
    );
}

function TurnOn() {
    const set = useSetMaintenance();
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, handleSubmit, formState: { errors } } = useForm({ resolver: zodResolver(form), defaultValues: { message: "", reason: "", confirm: "" } });
    const save = handleSubmit(({ message, reason }) => submit(() => set.mutateAsync({ enabled: true, message: message || null, ...(reason && { reason }) })));
    return (
        <form noValidate onSubmit={save} className="grid max-w-md gap-4">
            <p><strong>Maintenance is off.</strong> Everyone can work.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <Field label="What to tell people (optional)" hint="Such as when it will be over" error={errors.message?.message} {...register("message")} />
            <Field label="Why (optional)" hint="Kept in the platform's records, not shown to anyone" error={errors.reason?.message} {...register("reason")} />
            <Field label={`Type ${WORD} to confirm`} autoComplete="off" autoCapitalize="none" error={errors.confirm?.message} {...register("confirm")} />
            <Button type="submit" disabled={blocked}>Turn maintenance on</Button>
        </form>
    );
}
