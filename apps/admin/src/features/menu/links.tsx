import { useState } from "react";
import type { schemas } from "@coffee-shop/api-client";
import { useLinkOptionGroup, type useOptionGroups } from "@coffee-shop/api-client/react";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { useSubmit } from "@/lib/use-submit";

type Product = schemas.ProductListItem;
type Link = { label: string; product: Product; groupUuid: string };

// Which products have which groups, from either side. Each tick is saved by
// itself, one at a time: the server would link the same pair twice.
export function Links({ store, links }: { store: Store; links: Link[] }) {
    const link = useLinkOptionGroup(store.uuid);
    const { submit, error, blocked } = useSubmit();
    // The one being saved already shows what it will be
    const saving = link.isPending ? link.variables : undefined;
    const isOn = ({ product, groupUuid }: Link) =>
        saving?.productUuid === product.uuid && saving.groupUuid === groupUuid ? saving.displayOrder !== undefined : product.optionGroups.includes(groupUuid);
    const toggle = ({ product, groupUuid }: Link) => {
        if (blocked) return;
        const on = !product.optionGroups.includes(groupUuid);
        void submit(() => link.mutateAsync({ productUuid: product.uuid, groupUuid, ...(on && { displayOrder: product.optionGroups.length }) }));
    };
    return (
        <div className="grid gap-2 text-sm">
            <FormError error={error} messages={{ NOT_FOUND: "Someone else already took it off. Close this and open it again." }} />
            {links.map((entry) => (
                <label key={`${entry.product.uuid} ${entry.groupUuid}`} className="flex items-center gap-2">
                    {/* Not `disabled`, which would drop the focus */}
                    <input type="checkbox" className="aria-disabled:opacity-50" aria-disabled={blocked} checked={isOn(entry)} onChange={() => toggle(entry)} /> {entry.label}
                </label>
            ))}
        </div>
    );
}

export function ProductOptions({ store, product, groups }: { store: Store; product: Product; groups: ReturnType<typeof useOptionGroups> }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog trigger="Options…" label={`Options of ${product.name}…`} title={`Options of ${product.name}`} open={open} onOpenChange={setOpen}>
            <QueryView query={groups} empty="There are no option groups yet. Make one under “Option groups”.">
                {(all) => <Links store={store} links={all.filter(({ uuid, isActive }) => isActive || product.optionGroups.includes(uuid)).map(({ uuid, name, isActive }) => ({ label: isActive ? name : `${name} (removed)`, product, groupUuid: uuid }))} />}
            </QueryView>
            <p className="text-sm text-muted-foreground">Each tick is saved straight away.</p>
        </Dialog>
    );
}
