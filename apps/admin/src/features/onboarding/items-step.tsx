import { useEffect, useRef, useState } from "react";
import { parseMoneyInput } from "@coffee-shop/api-client";
import { tenantKeys, useApi, useTenantUuid } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useQueryClient } from "@tanstack/react-query";
import { useFieldArray, useForm } from "react-hook-form";
import { z } from "zod";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { addToMenu, itemKey, SAMPLE_MENU, type WantedMenu } from "./sample-menu";

const MAX_ITEMS = 5;
const itemsForm = z.object({
    category: z.string().trim().min(1, "Enter a category, like Coffee").max(100),
    items: z.array(z.object({
        name: z.string().trim().min(1, "Enter a name").max(100),
        price: z.string().transform((text, ctx) => {
            const price = parseMoneyInput(text);
            if (price !== null) return price;
            ctx.addIssue({ code: "custom", message: "Enter a price, like 3.50" });
            return z.NEVER;
        }),
    })).superRefine((items, ctx) => {
        const names = items.map(({ name }) => name.toLowerCase());
        names.forEach((name, i) => {
            if (name && names.indexOf(name) < i) ctx.addIssue({ code: "custom", path: [i, "name"], message: "This one is on the list already" });
        });
    }),
});

export function ItemsStep({ storeUuid, resuming, onSaved, onLeaveRest }: {
    storeUuid: string;
    resuming: boolean; // part of the sample menu is there
    onSaved: () => void;
    onLeaveRest: () => void;
}) {
    const { client } = useApi();
    const queries = useQueryClient();
    const tenantUuid = useTenantUuid() ?? "";
    const { submit, error, secondsLeft, blocked } = useSubmit();
    const [running, setRunning] = useState<{ menu: WantedMenu; added: ReadonlySet<string> }>();
    const { register, control, handleSubmit, formState: { errors } } = useForm({
        resolver: zodResolver(itemsForm),
        defaultValues: { category: "", items: [{ name: "", price: "" }] },
    });
    const rows = useFieldArray({ control, name: "items" });

    // Going away in the middle stops it; what is added stays
    const gone = useRef<AbortController>(null);
    useEffect(() => {
        const controller = new AbortController();
        gone.current = controller;
        return () => controller.abort();
    }, []);

    const reload = () => queries.invalidateQueries({ queryKey: tenantKeys(tenantUuid).menu(storeUuid) });
    async function add(menu: WantedMenu) {
        const signal = gone.current?.signal;
        if (!signal) return;
        setRunning({ menu, added: new Set() });
        const done = await submit(async () => {
            await addToMenu(client, storeUuid, menu, {
                signal,
                onAdded: (key) => setRunning((now) => now && { ...now, added: new Set([...now.added, key]) }),
            });
            return true;
        });
        // Not after a failure: the step would count as done, and take the
        // form and the error with it
        if (!done || signal.aborted) return;
        await reload();
        onSaved();
    }

    const all = running?.menu.flatMap(({ name, items }) => items.map((item) => ({ name: item.name, key: itemKey(name, item.name) }))) ?? [];
    const addedCount = running?.added.size ?? 0;
    return (
        <>
            <FormError error={error} secondsLeft={secondsLeft} />
            {running && (
                <section aria-label="Progress" className="grid gap-2 rounded-md border p-3 text-sm">
                    <p role="status">{addedCount} of {all.length} added</p>
                    <ul>{all.map(({ key, name }, i) => <li key={key}>{name}: {running.added.has(key) ? "added" : blocked && i === addedCount ? "adding…" : "not yet"}</li>)}</ul>
                    {error !== undefined && (
                        <p>
                            Trying again adds only what is missing.{" "}
                            {addedCount > 0 && <Button variant="link" onClick={() => void reload().then(onLeaveRest)}>Go on without the rest</Button>}
                        </p>
                    )}
                </section>
            )}
            <section className="grid justify-items-start gap-2">
                <h2 className="font-medium">{resuming ? "Finish the sample menu" : "Start with a sample menu"}</h2>
                <p className="text-sm text-muted-foreground">
                    {resuming
                        ? "Some of it is there already. This adds the rest, and nothing twice."
                        : "Coffee, tea and food: 8 items in 3 categories, with a choice of size for some. The prices are examples."}
                </p>
                <Button disabled={blocked} onClick={() => void add(SAMPLE_MENU)}>{resuming ? "Add the rest" : "Add the sample menu"}</Button>
                {resuming && <Button variant="link" disabled={blocked} onClick={onLeaveRest}>Go on without the rest</Button>}
            </section>
            <section className="grid gap-3 border-t pt-4">
                <h2 className="font-medium">Or add your own</h2>
                <form noValidate onSubmit={(event) => void handleSubmit(({ category, items }) => add([{ name: category, items: items.map(({ name, price }) => ({ name, basePrice: price })) }]))(event)} className="grid gap-4">
                    <Field label="Category" hint="Like Coffee. A category that exists already is used again." error={errors.category?.message} {...register("category")} />
                    {rows.fields.map((row, i) => (
                        <div key={row.id} className="grid items-start gap-3 sm:grid-cols-[1fr_8rem_auto]">
                            <Field label={`Item ${i + 1}`} error={errors.items?.[i]?.name?.message} {...register(`items.${i}.name`)} />
                            <Field label={`Price ${i + 1} (USD)`} inputMode="decimal" error={errors.items?.[i]?.price?.message} {...register(`items.${i}.price`)} />
                            {rows.fields.length > 1 && <Button variant="link" className="sm:mt-8" aria-label={`Remove item ${i + 1}`} onClick={() => rows.remove(i)}>Remove</Button>}
                        </div>
                    ))}
                    {rows.fields.length < MAX_ITEMS && <Button variant="outline" onClick={() => rows.append({ name: "", price: "" })}>Add another item</Button>}
                    <Button type="submit" disabled={blocked}>Save items</Button>
                </form>
            </section>
        </>
    );
}
