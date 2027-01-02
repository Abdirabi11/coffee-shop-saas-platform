import { useState } from "react";
import { formatMoney, type schemas } from "@coffee-shop/api-client";
import { useCategories, useOptionGroups, useStore, useUpdateProduct } from "@coffee-shop/api-client/react";
import { Link, useSearchParams } from "react-router";
import { useReadOnly } from "@/app/session";
import { type Store, StoreContent } from "@/app/store-page";
import { FormError } from "@/components/form-error";
import { QueryView } from "@/components/query-view";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { BulkBar } from "./bulk";
import { AddCategory, Categories, CategoryDialog } from "./categories";
import { ProductOptions } from "./links";
import { ProductDialog } from "./product-dialog";
import { ScheduleDialog } from "./schedule-dialog";
import { inOrder, statusOf } from "./status";

export const MenuPage = () => <StoreContent title="Menu" managersOnly>{(store) => <Menu store={store} />}</StoreContent>;

function Menu({ store }: { store: Store }) {
    // Again every minute: schedules start and end by themselves
    const menu = useCategories(store.uuid, { refetchInterval: 60_000 });
    const details = useStore(store.uuid);
    return (
        <>
            <p className="text-sm text-muted-foreground">There is no draft: every change is live for customers and tills straight away.</p>
            <Link to={`/s/${store.uuid}/menu/options`} className="justify-self-start text-sm underline">Option groups, like size and milk</Link>
            <QueryView query={details}>
                {(details) => <QueryView query={menu}>{(categories) => <Editor store={store} details={details} categories={inOrder(categories)} now={menu.dataUpdatedAt} onStale={() => void menu.refetch()} />}</QueryView>}
            </QueryView>
        </>
    );
}

export type MenuProps = { store: Store; details: schemas.StoreDetail; categories: schemas.CategoryListItem[] };

function Editor({ now, onStale, ...menu }: MenuProps & { now: number; onStale: () => void }) {
    const { store, categories } = menu;
    const groups = useOptionGroups(store.uuid);
    const readOnly = useReadOnly();
    const [params, setParams] = useSearchParams();
    const category = categories.find(({ uuid }) => uuid === params.get("category")) ?? categories[0];
    // Kept from one category to the next, so that a change can be for several
    const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
    const pick = (uuids: string[], on: boolean) => setPicked(new Set(on ? [...picked, ...uuids] : [...picked].filter((uuid) => !uuids.includes(uuid))));
    const chosen = categories.flatMap(({ products }) => inOrder(products)).filter(({ uuid }) => picked.has(uuid));
    const choose = (category: string) => setParams({ category }, { replace: true });
    if (!category) return <div className="grid justify-items-start gap-3"><p>Nothing on the menu yet. Start with a category, like “Coffee”.</p><AddCategory store={store} categories={categories} onAdded={choose} /></div>;
    return (
        <div className="grid items-start gap-6 md:grid-cols-[18rem_1fr]">
            <section aria-label="Categories" className="grid gap-3">
                <Categories store={store} categories={categories} chosen={category.uuid} onChoose={choose} onStale={onStale} />
                <AddCategory store={store} categories={categories} onAdded={choose} />
            </section>
            <section aria-label={category.name} className="grid gap-3">
                <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg font-medium">{category.name}</h2>
                    <CategoryDialog key={category.uuid} store={store} category={category} />
                    <ScheduleDialog key={`${category.uuid} schedule`} store={store} of={{ categoryUuid: category.uuid }} item={category} />
                    <ProductDialog {...menu} category={category} />
                </div>
                {chosen.length > 0 && <BulkBar store={store} currency={menu.details.currency} products={chosen} onClear={() => setPicked(new Set())} />}
                {category.products.length === 0 ? <p>No products in this category yet.</p> : (
                    <>
                        {!readOnly && <label className="flex items-center gap-2 px-3 text-sm"><input type="checkbox" checked={category.products.every(({ uuid }) => picked.has(uuid))} onChange={(event) => pick(category.products.map(({ uuid }) => uuid), event.target.checked)} /> Choose all in {category.name}</label>}
                        <ul className="grid gap-2">{inOrder(category.products).map((product) => <Row key={product.uuid} {...menu} category={category} product={product} groups={groups} status={statusOf(product, category, now, store.timezone)} picked={picked.has(product.uuid)} onPick={(on) => pick([product.uuid], on)} />)}</ul>
                    </>
                )}
            </section>
        </div>
    );
}

function Row({ category, product, groups, status, picked, onPick, ...menu }: MenuProps & { picked: boolean; onPick: (on: boolean) => void; groups: ReturnType<typeof useOptionGroups>; category: schemas.CategoryListItem; product: schemas.ProductListItem; status: string | null }) {
    const readOnly = useReadOnly();
    const update = useUpdateProduct(menu.store.uuid);
    const { submit, error, blocked } = useSubmit();
    return (
        <li className="grid gap-2 rounded-lg border bg-card p-3">
            <div className="flex flex-wrap items-center gap-3">
                {!readOnly && <input type="checkbox" aria-label={`Choose ${product.name}`} checked={picked} onChange={(event) => onPick(event.target.checked)} />}
                {product.imageUrl && <img src={product.imageUrl} alt="" loading="lazy" className="size-12 rounded-md object-cover" />}
                <div className="grid justify-items-start gap-1">
                    <ProductDialog {...menu} categories={menu.categories} category={category} product={product} />
                    <span className="text-sm text-muted-foreground">
                        {[formatMoney(product.basePrice, menu.details.currency), product.isFeatured && "Featured", product.trackInventory && "Stock is counted"].filter(Boolean).join(" · ")}
                    </span>
                </div>
                <div className="ml-auto flex flex-wrap items-center gap-3 text-sm">
                    <strong>{status ?? "On sale"}</strong>
                    <ProductOptions store={menu.store} product={product} groups={groups} />
                    <ScheduleDialog store={menu.store} of={{ productUuid: product.uuid }} item={product} />
                    {!readOnly && <Button variant="outline" aria-label={`${product.name}: ${product.isAvailable ? "mark sold out" : "put back on sale"}`} disabled={blocked} onClick={() => void submit(() => update.mutateAsync({ productUuid: product.uuid, isAvailable: !product.isAvailable }))}>
                        {product.isAvailable ? "Mark sold out" : "Put back on sale"}
                    </Button>}
                </div>
            </div>
            <FormError error={error} />
        </li>
    );
}
