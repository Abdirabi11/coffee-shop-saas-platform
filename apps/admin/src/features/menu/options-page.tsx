import { type FormEvent, useState } from "react";
import { formatMoney, parseMoneyInput, type schemas } from "@coffee-shop/api-client";
import { useAddOption, useCategories, useCreateOptionGroup, useOptionGroups, useStore, useUpdateOption, useUpdateOptionGroup } from "@coffee-shop/api-client/react";
import { Link } from "react-router";
import { useReadOnly } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { Links } from "./links";
import { asInput, inOrder } from "./status";

type Group = schemas.OptionGroup;
type Option = Group["options"][number];
type Products = schemas.ProductListItem[];

export const OptionsPage = () => <StoreContent title="Option groups" managersOnly>{(store) => <Library store={store} />}</StoreContent>;

function Library({ store }: { store: Store }) {
    const groups = useOptionGroups(store.uuid), categories = useCategories(store.uuid), details = useStore(store.uuid);
    return (
        <>
            <p className="text-sm text-muted-foreground">What customers choose with a product. Changes are live straight away, for every product that uses the group. <Link to={`/s/${store.uuid}/menu`} className="underline">Back to the menu</Link></p>
            <NewGroup store={store} />
            <QueryView query={details}>
                {({ currency }) => (
                    <QueryView query={categories}>
                        {(categories) => (
                            <QueryView query={groups} empty="No option groups yet.">
                                {(all) => <ul className="grid gap-3">{all.map((group) => <GroupCard key={group.uuid} store={store} group={group} currency={currency} products={inOrder(categories).flatMap(({ products }) => inOrder(products))} />)}</ul>}
                            </QueryView>
                        )}
                    </QueryView>
                )}
            </QueryView>
        </>
    );
}

const usedBy = ({ productCount }: Group) => (productCount === 0 ? "no product yet" : `${productCount} ${productCount === 1 ? "product" : "products"}`);
const ruleOf = ({ selectionType, minSelections: min, maxSelections: max }: Group) => {
    if (selectionType === "SINGLE") return min > 0 ? "Choose one" : "Choose one or none";
    const range = max === null ? (min > 0 ? `at least ${min}` : "any number") : min === max ? `${min}` : min > 0 ? `${min} to ${max}` : `up to ${max}`;
    return `Choose ${range}${selectionType === "QUANTITY" ? ", the same one more than once too" : ""}`;
};

function GroupCard({ store, group, currency, products }: { store: Store; group: Group; currency: string; products: Products }) {
    const on = group.options.filter(({ isActive }) => isActive);
    const ready = on.filter(({ isAvailable }) => isAvailable).length;
    const short = group.selectionType === "QUANTITY" ? group.minSelections > 0 && ready === 0 : ready < group.minSelections;
    return (
        <li aria-label={group.name} className="grid gap-3 rounded-lg border bg-card p-4 text-sm">
            <div className="flex flex-wrap items-center gap-3">
                <div><h2 className="font-medium">{group.name}{!group.isActive && " (removed)"}</h2><p className="text-muted-foreground">{ruleOf(group)} · Used by {usedBy(group)}</p></div>
                <div className="ml-auto flex flex-wrap gap-3">
                    <EditGroup store={store} group={group} />
                    <GroupProducts store={store} group={group} products={products} />
                </div>
            </div>
            {short && group.isActive && group.productCount > 0 && <p role="alert">Too few options to choose from: {usedBy(group)} can't be ordered.</p>}
            <ul className="grid gap-2">{group.options.map((option) => <OptionRow key={option.uuid} store={store} option={option} currency={currency} />)}</ul>
            <OptionDialog store={store} group={group} currency={currency} />
        </li>
    );
}

function NewGroup({ store }: { store: Store }) {
    const [open, setOpen] = useState(false);
    const create = useCreateOptionGroup(store.uuid);
    return (
        <div><Dialog trigger="Add an option group…" title="Add an option group" open={open} onOpenChange={setOpen}>
            <GroupForm action="Add group" save={async ({ maxSelections, ...rules }) => { await create.mutateAsync({ ...rules, ...(maxSelections !== null && { maxSelections }) }); setOpen(false); }} />
        </Dialog></div>
    );
}

function EditGroup({ store, group }: { store: Store; group: Group }) {
    const [open, setOpen] = useState(false);
    const update = useUpdateOptionGroup(store.uuid, group.uuid);
    const { submit, error, blocked } = useSubmit();
    return (
        <Dialog trigger="Edit…" label={`Edit ${group.name}…`} title={group.name} open={open} onOpenChange={setOpen}>
            <p className="text-sm"><strong>Used by {usedBy(group)}.</strong> A change here is a change to each of them.</p>
            <GroupForm group={group} action="Save" save={async (rules) => { await update.mutateAsync(rules); setOpen(false); }} />
            <div className="grid gap-3 border-t pt-4 text-sm">
                <FormError error={error} />
                <p>{group.isActive ? "Removing it takes it off every product. You can put it back as it was." : "It is off every product now."}</p>
                <Button variant="outline" disabled={blocked} onClick={() => void submit(() => update.mutateAsync({ isActive: !group.isActive }))}>{group.isActive ? "Remove the group" : "Put the group back"}</Button>
            </div>
        </Dialog>
    );
}

const TYPES = [["SINGLE", "One of them"], ["MULTIPLE", "Several, each once"], ["QUANTITY", "Several, and more of the same"]] as const;
type Rules = { name: string; selectionType: Group["selectionType"]; minSelections: number; maxSelections: number | null; isRequired: boolean };

function GroupForm({ group, action, save }: { group?: Group; action: string; save: (rules: Rules) => Promise<void> }) {
    const [name, setName] = useState(group?.name ?? "");
    const [type, setType] = useState<Group["selectionType"]>(group?.selectionType ?? "SINGLE");
    const [least, setLeast] = useState(String(group?.minSelections ?? 0));
    const [most, setMost] = useState(String(group?.maxSelections ?? ""));
    const [tried, setTried] = useState(false);
    const { submit, error, blocked } = useSubmit();
    const single = type === "SINGLE";
    const min = single ? Math.min(Number(least) || 0, 1) : Number(least), max = single ? 1 : most.trim() ? Number(most) : null;
    const whole = (value: number, from: number) => Number.isInteger(value) && value >= from && value <= 50;
    const problems = {
        name: name.trim() ? undefined : "Enter a name",
        least: whole(min, 0) ? undefined : "0 to 50",
        most: max !== null && !whole(max, 1) ? "1 to 50, or empty" : max !== null && min > max ? "Less than the least" : undefined,
    };
    const send = (event: FormEvent) => {
        event.preventDefault();
        setTried(true);
        if (Object.values(problems).some(Boolean)) return;
        // The server asks for the least whether it says required or not
        void submit(() => save({ name: name.trim(), selectionType: type, minSelections: min, maxSelections: max, isRequired: min > 0 }));
    };
    return (
        <form noValidate onSubmit={send} className="grid gap-4">
            <FormError error={error} />
            <Field label="Name" maxLength={100} autoComplete="off" value={name} error={tried ? problems.name : undefined} onChange={(event) => setName(event.target.value)} />
            <Select label="Customers choose" options={TYPES} value={type} onChange={(event) => setType(TYPES.find(([value]) => value === event.target.value)?.[0] ?? type)} />
            {single
                ? <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={min > 0} onChange={(event) => setLeast(event.target.checked ? "1" : "0")} /> They have to choose</label>
                : (
                    <div className="grid grid-cols-2 gap-3">
                        <Field label="At least" inputMode="numeric" hint="0: they may skip it" value={least} error={tried ? problems.least : undefined} onChange={(event) => setLeast(event.target.value)} />
                        <Field label="At most" inputMode="numeric" hint="Empty: no limit" value={most} error={tried ? problems.most : undefined} onChange={(event) => setMost(event.target.value)} />
                    </div>
                )}
            <Button type="submit" disabled={blocked}>{action}</Button>
        </form>
    );
}

function GroupProducts({ store, group, products }: { store: Store; group: Group; products: Products }) {
    const [open, setOpen] = useState(false);
    return (
        <Dialog trigger="Products…" label={`Products with ${group.name}…`} title={`Products with ${group.name}`} open={open} onOpenChange={setOpen}>
            {products.length === 0 ? <p className="text-sm">No products yet.</p> : <Links store={store} links={products.map((product) => ({ label: product.name, product, groupUuid: group.uuid }))} />}
            <p className="text-sm text-muted-foreground">Each tick is saved straight away.</p>
        </Dialog>
    );
}

function OptionRow({ store, option, currency }: { store: Store; option: Option; currency: string }) {
    const readOnly = useReadOnly();
    const update = useUpdateOption(store.uuid, option.uuid);
    const { submit, error, blocked } = useSubmit();
    const { name, isActive, isAvailable, extraCost } = option;
    const flip = (action: string, change: { isActive?: boolean; isAvailable?: boolean }) =>
        <Button variant="link" aria-label={`${name}: ${action.toLowerCase()}`} disabled={blocked} onClick={() => void submit(() => update.mutateAsync(change))}>{action}</Button>;
    return (
        <li className="grid gap-2">
            <div className="flex flex-wrap items-center gap-3">
                <span>{name}{extraCost > 0 && ` +${formatMoney(extraCost, currency)}`}{!isActive ? " (removed)" : !isAvailable && " (sold out)"}</span>
                {readOnly ? null : isActive
                    ? <><OptionDialog store={store} option={option} currency={currency} />{flip(isAvailable ? "Mark sold out" : "Put back on sale", { isAvailable: !isAvailable })}{flip("Remove", { isActive: false })}</>
                    : flip("Put back", { isActive: true })}
            </div>
            <FormError error={error} />
        </li>
    );
}

// Changes an option, or adds one to `group`
function OptionDialog({ store, currency, ...of }: { store: Store; currency: string } & ({ group: Group; option?: undefined } | { option: Option; group?: undefined })) {
    const { group, option } = of;
    const [open, setOpen] = useState(false);
    const title = option ? `Edit ${option.name}` : `Add an option to ${group.name}`;
    const add = useAddOption(store.uuid, group?.uuid ?? ""), update = useUpdateOption(store.uuid, option?.uuid ?? "");
    return (
        <div><Dialog trigger={option ? "Edit…" : "Add an option…"} label={`${title}…`} triggerClass="h-8 px-3" title={title} open={open} onOpenChange={setOpen}>
            <OptionForm option={option} currency={currency} save={async (body) => {
                if (group) await add.mutateAsync({ ...body, order: Math.max(-1, ...group.options.map(({ order }) => order)) + 1 });
                else await update.mutateAsync(body);
                setOpen(false);
            }} />
        </Dialog></div>
    );
}

function OptionForm({ option, currency, save }: { option?: Option; currency: string; save: (body: { name: string; extraCost: number }) => Promise<void> }) {
    const [name, setName] = useState(option?.name ?? "");
    const [cost, setCost] = useState(asInput(option?.extraCost ?? 0));
    const [tried, setTried] = useState(false);
    const { submit, error, blocked } = useSubmit();
    const extraCost = parseMoneyInput(cost);
    return (
        <form noValidate className="grid gap-4" onSubmit={(event) => { event.preventDefault(); setTried(true); if (name.trim() && extraCost !== null) void submit(() => save({ name: name.trim(), extraCost })); }}>
            <FormError error={error} />
            <Field label="Name" maxLength={100} autoComplete="off" value={name} error={tried && !name.trim() ? "Enter a name" : undefined} onChange={(event) => setName(event.target.value)} />
            <Field label={`Extra cost (${currency})`} inputMode="decimal" autoComplete="off" hint="Added to the product's price, before tax" value={cost} error={tried && extraCost === null ? "Enter a price, like 0.50" : undefined} onChange={(event) => setCost(event.target.value)} />
            <Button type="submit" disabled={blocked}>{option ? "Save" : "Add option"}</Button>
        </form>
    );
}
