import { estimateOrder, formatMoney, type schemas } from "@coffee-shop/api-client";
import { useSetStorePricing, useStore } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";

// "8.25" or "8,25"; null if it isn't a percentage with at most two decimals
export function parsePercent(text: string): number | null {
    const match = text.trim().match(/^\d{1,3}(?:[.,]\d{1,2})?$/);
    const rate = match ? Number(match[0].replace(",", ".")) : NaN;
    return rate <= 100 ? rate : null;
}

const PERCENT = "Enter a percentage from 0 to 100, like 8 or 8.25";
const form = z.object({ noTax: z.boolean(), tax: z.string(), service: z.string() }).transform(({ noTax, tax, service }, ctx) => {
    const taxRate = noTax ? 0 : parsePercent(tax);
    const serviceChargeRate = service.trim() ? parsePercent(service) : 0;
    const issue = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
    if (taxRate === null) issue("tax", PERCENT);
    // Left at nothing by accident, every sale would be short of its tax
    else if (taxRate === 0 && !noTax) issue("tax", "Enter your rate, or tick “I don't charge tax”");
    if (serviceChargeRate === null) issue("service", PERCENT);
    return taxRate === null || serviceChargeRate === null ? z.NEVER : { taxRate, serviceChargeRate };
});

export function TaxStep({ storeUuid, confirmed, onSaved }: { storeUuid: string; confirmed: boolean; onSaved: () => void }) {
    return <QueryView query={useStore(storeUuid)}>{(store) => <TaxForm store={store} confirmed={confirmed} onSaved={onSaved} />}</QueryView>;
}

function TaxForm({ store, confirmed, onSaved }: { store: schemas.StoreDetail; confirmed: boolean; onSaved: () => void }) {
    const save = useSetStorePricing(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const { register, control, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(form),
        defaultValues: {
            noTax: confirmed && store.taxRate === 0,
            tax: store.taxRate ? String(store.taxRate) : "",
            service: store.serviceChargeRate ? String(store.serviceChargeRate) : "",
        },
    });
    const [noTax, tax, service] = useWatch({ control, name: ["noTax", "tax", "service"] });
    const example = estimateOrder([{ basePrice: 1000, quantity: 1 }], {
        taxRate: noTax ? 0 : parsePercent(tax) ?? 0,
        serviceChargeRate: parsePercent(service) ?? 0,
    });
    const money = (amount: number) => formatMoney(amount, store.currency);
    return (
        <>
            <p><strong>Tax is added on top of your menu prices.</strong> They don't include it, so a customer pays more than the price on the menu.</p>
            <FormError error={error} secondsLeft={secondsLeft} />
            <form noValidate onSubmit={handleSubmit(async (body) => { if (await submit(() => save.mutateAsync(body))) onSaved(); })} className="grid gap-4">
                <Field label="Tax (%)" inputMode="decimal" disabled={noTax} error={errors.tax?.message} {...register("tax")} />
                <label className="flex items-center gap-2 text-sm"><input type="checkbox" {...register("noTax")} /> I don't charge tax</label>
                <Field label="Service charge (%)" inputMode="decimal" hint="Leave empty if you don't have one" error={errors.service?.message} {...register("service")} />
                <div role="status" className="rounded-md border p-3 text-sm">
                    For an item of {money(example.subtotal)}: tax {money(example.taxAmount)}, service charge {money(example.serviceCharge)}. The
                    customer pays <strong>{money(example.totalAmount)}</strong>.
                </div>
                <Button type="submit" disabled={blocked}>Save</Button>
            </form>
        </>
    );
}
