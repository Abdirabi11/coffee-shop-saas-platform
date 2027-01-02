import { useState } from "react";
import { formatMoney, type schemas } from "@coffee-shop/api-client";
import { useSetAvailability, useSetPrices } from "@coffee-shop/api-client/react";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { newPrice, type Way, WAYS } from "./prices";

type Props = { store: Store; currency: string; products: schemas.ProductListItem[]; onClear: () => void };

// What can be done with all chosen products at once
export function BulkBar({ store, currency, products, onClear }: Props) {
    const set = useSetAvailability(store.uuid);
    const { submit, error, blocked } = useSubmit();
    const [open, setOpen] = useState(false);
    const flip = (isAvailable: boolean) => void submit(() => set.mutateAsync({ productUuids: products.map(({ uuid }) => uuid), isAvailable }));
    return (
        <section aria-label="Chosen products" className="grid gap-3 rounded-lg border bg-card p-3 text-sm">
            <div className="flex flex-wrap items-center gap-3">
                <strong role="status">{products.length} chosen</strong>
                <Dialog trigger="Change prices…" title={`Change ${products.length} ${products.length === 1 ? "price" : "prices"}`} open={open} onOpenChange={setOpen}>
                    <Prices store={store} currency={currency} products={products} />
                </Dialog>
                <Button variant="outline" disabled={blocked} onClick={() => flip(false)}>Mark all sold out</Button>
                <Button variant="outline" disabled={blocked} onClick={() => flip(true)}>Put all back on sale</Button>
                <Button variant="link" onClick={onClear}>Choose none</Button>
            </div>
            <FormError error={error} />
        </section>
    );
}

function Prices({ store, currency, products }: Omit<Props, "onClear">) {
    // As they were when this opened: after a failure, trying again sets the
    // same prices, and doesn't raise them twice
    const [before] = useState(products);
    const set = useSetPrices(store.uuid);
    const { submit, error, blocked } = useSubmit();
    const [way, setWay] = useState<Way>("UP_PERCENT");
    const [typed, setTyped] = useState("");
    const [failed, setFailed] = useState<string[]>();
    const money = (minor: number) => formatMoney(minor, currency);

    const plan = before.map(({ uuid, name, basePrice }) => ({ uuid, name, basePrice, next: newPrice(basePrice, way, typed) }));
    const changes = plan.flatMap(({ uuid, basePrice, next }) => (next && next.price !== basePrice ? [{ productUuid: uuid, newPrice: next.price }] : []));
    const impossible = plan.some(({ next }) => !next);

    if (failed) {
        const names = before.filter(({ uuid }) => failed.includes(uuid)).map(({ name }) => name);
        return <div role="status" className="grid gap-2 text-sm"><p>{changes.length - names.length} of {changes.length} changed.</p>{names.length > 0 && <p className="text-destructive">Not changed: {names.join(", ")}. Look whether they are still there, then try again.</p>}</div>;
    }
    return (
        <form noValidate className="grid gap-4 text-sm" onSubmit={(event) => { event.preventDefault(); void submit(async () => setFailed(await set.mutateAsync(changes))); }}>
            <FormError error={error} />
            <div className="grid grid-cols-2 gap-3">
                <Select label="Change" options={WAYS} value={way} disabled={blocked} onChange={(event) => setWay(WAYS.find(([value]) => value === event.target.value)?.[0] ?? way)} />
                <Field label={way.endsWith("PERCENT") ? "Percent" : `Amount (${currency})`} inputMode="decimal" autoComplete="off" value={typed} disabled={blocked} error={typed && impossible ? "Not for every product" : undefined} onChange={(event) => setTyped(event.target.value)} />
            </div>
            <table className="w-full text-left">
                <thead><tr className="border-b"><th scope="col" className="py-2 font-medium">Product</th><th scope="col" className="py-2 font-medium">Now</th><th scope="col" className="py-2 font-medium">New</th></tr></thead>
                <tbody>
                    {plan.map(({ uuid, name, basePrice, next }) => (
                        <tr key={uuid} className="border-b align-top">
                            <th scope="row" className="py-2 font-normal">{name}</th>
                            <td className="py-2">{money(basePrice)}</td>
                            <td className="py-2">{!next ? "–" : next.price === basePrice && !next.exact ? "No change" : <><strong>{money(next.price)}</strong>{next.exact && <span className="block text-xs text-muted-foreground">rounded from {next.exact}</span>}</>}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
            <p className="text-muted-foreground">Before tax. Live for customers and tills straight away.</p>
            <Button type="submit" disabled={blocked || impossible || changes.length === 0}>{blocked ? "Changing…" : `Change ${changes.length} ${changes.length === 1 ? "price" : "prices"}`}</Button>
        </form>
    );
}
