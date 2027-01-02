import { type FormEvent, useLayoutEffect, useRef, useState } from "react";
import type { schemas } from "@coffee-shop/api-client";
import { useCreateCategory, useDeleteCategory, useReorderCategories, useUpdateCategory } from "@coffee-shop/api-client/react";
import { useReadOnly } from "@/app/session";
import type { Store } from "@/app/store-page";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import { cn } from "@/lib/utils";
import { ImageField } from "./image-field";
import { freeSlug } from "./status";

type Category = schemas.CategoryListItem;

// In menu order: dragged, or moved with the arrows
export function Categories({ store, categories, chosen, onChoose, onStale }: { store: Store; categories: Category[]; chosen: string; onChoose: (uuid: string) => void; onStale: () => void }) {
    const readOnly = useReadOnly();
    const reorder = useReorderCategories(store.uuid);
    const { submit, error, blocked } = useSubmit();
    // Shown before the server has answered, and dropped when it refuses
    const [wanted, setWanted] = useState<string[]>();
    const [dragged, setDragged] = useState<string>();
    const [said, setSaid] = useState("");
    const pressed = useRef<HTMLButtonElement>(null);
    const order = wanted ?? categories.map(({ uuid }) => uuid);
    const shown = wanted ? [...categories].sort((a, b) => wanted.indexOf(a.uuid) - wanted.indexOf(b.uuid)) : categories;

    // A row that moves in the page loses the focus
    const key = order.join();
    useLayoutEffect(() => { pressed.current?.focus(); pressed.current = null; }, [key]);

    const move = (uuid: string, to: number) => {
        if (blocked || to < 0 || to >= order.length || order[to] === uuid) return;
        const next = order.filter((other) => other !== uuid);
        next.splice(to, 0, uuid);
        setWanted(next);
        setSaid(`${categories.find((category) => category.uuid === uuid)?.name} is now ${to + 1} of ${order.length}`);
        void submit(async () => {
            try {
                await reorder.mutateAsync(next);
            } catch (failure) {
                setSaid("");
                onStale();
                throw failure;
            } finally {
                setWanted(undefined);
            }
        });
    };
    return (
        <>
            <FormError error={error} />
            <ul className="grid gap-1">
                {shown.map(({ uuid, name, isActive, isAvailable }, i) => (
                    <li
                        key={uuid}
                        draggable={!readOnly}
                        onDragStart={() => setDragged(uuid)}
                        onDragEnd={() => setDragged(undefined)}
                        onDragOver={(event) => { if (dragged) event.preventDefault(); }}
                        onDrop={(event) => { event.preventDefault(); if (dragged) move(dragged, i); }}
                        className={cn("flex items-center gap-1 rounded-md border bg-card pr-1", !readOnly && "cursor-grab", dragged === uuid && "opacity-50")}
                    >
                        <button type="button" aria-current={uuid === chosen} onClick={() => onChoose(uuid)} className="flex-1 cursor-pointer rounded-md px-3 py-2 text-left text-sm aria-[current=true]:font-semibold aria-[current=true]:underline">
                            {name}{!isActive ? " (hidden)" : !isAvailable && " (sold out)"}
                        </button>
                        {(readOnly ? [] : [["up", "↑", i - 1], ["down", "↓", i + 1]] as const).map(([way, arrow, to]) => (
                            // Not `disabled`, which would drop the focus
                            <Button key={way} variant="outline" className="h-7 px-2 aria-disabled:opacity-40" aria-label={`Move ${name} ${way}`} aria-disabled={blocked || to < 0 || to >= shown.length} onClick={(event) => { pressed.current = event.currentTarget; move(uuid, to); }}>{arrow}</Button>
                        ))}
                    </li>
                ))}
            </ul>
            <p role="status" className="sr-only">{said}</p>
        </>
    );
}

export function AddCategory({ store, categories, onAdded }: { store: Store; categories: Category[]; onAdded: (uuid: string) => void }) {
    const [open, setOpen] = useState(false);
    const create = useCreateCategory(store.uuid);
    return (
        <Dialog trigger="Add a category…" title="Add a category" open={open} onOpenChange={setOpen}>
            <NameForm action="Add category" save={async (name) => {
                const last = Math.max(-1, ...categories.map(({ order }) => order));
                const { uuid } = await create.mutateAsync({ name, slug: freeSlug(name, categories.map(({ slug }) => slug)), order: last + 1 });
                setOpen(false);
                onAdded(uuid);
            }} />
        </Dialog>
    );
}

export function CategoryDialog({ store, category }: { store: Store; category: Category }) {
    const [open, setOpen] = useState(false);
    const update = useUpdateCategory(store.uuid, category.uuid);
    const { submit, error, blocked } = useSubmit();
    const flip = (change: { isActive?: boolean; isAvailable?: boolean }) => void submit(() => update.mutateAsync(change));
    return (
        <Dialog trigger="Edit category…" title={category.name} open={open} onOpenChange={setOpen}>
            <NameForm name={category.name} action="Rename" save={async (name) => { await update.mutateAsync({ name }); }} />
            <CategoryImage store={store} category={category} />
            <div className="grid gap-3 border-t pt-4 text-sm">
                <FormError error={error} />
                <p>These apply to everything in it, straight away.</p>
                <Button variant="outline" disabled={blocked} onClick={() => flip({ isActive: !category.isActive })}>{category.isActive ? "Hide the category" : "Show the category"}</Button>
                <Button variant="outline" disabled={blocked} onClick={() => flip({ isAvailable: !category.isAvailable })}>{category.isAvailable ? "Mark it all sold out" : "Put it back on sale"}</Button>
            </div>
            <Delete store={store} category={category} />
        </Dialog>
    );
}

function CategoryImage({ store, category }: { store: Store; category: Category }) {
    const update = useUpdateCategory(store.uuid, category.uuid);
    const { submit, error, blocked } = useSubmit();
    const [url, setUrl] = useState(category.imageUrl);
    const [uploading, setUploading] = useState(false);
    return (
        <div className="grid gap-3 border-t pt-4">
            <FormError error={error} />
            <ImageField storeUuid={store.uuid} kind="category" url={url} onChange={setUrl} onBusy={setUploading} />
            {url !== category.imageUrl && <Button disabled={blocked || uploading} onClick={() => void submit(() => update.mutateAsync({ imageUrl: url }))}>Save the image</Button>}
        </div>
    );
}

function NameForm({ name: current = "", action, save }: { name?: string; action: string; save: (name: string) => Promise<void> }) {
    const [name, setName] = useState(current);
    const [problem, setProblem] = useState<string>();
    const { submit, error, blocked } = useSubmit();
    const send = (event: FormEvent) => {
        event.preventDefault();
        const typed = name.trim();
        setProblem(typed ? undefined : "Enter a name");
        if (typed) void submit(() => save(typed));
    };
    return (
        <form noValidate onSubmit={send} className="grid gap-3">
            <FormError error={error} />
            <Field label="Name" maxLength={100} autoComplete="off" value={name} error={problem} onChange={(event) => setName(event.target.value)} />
            <Button type="submit" disabled={blocked || name.trim() === current}>{action}</Button>
        </form>
    );
}

function Delete({ store, category }: { store: Store; category: Category }) {
    const [sure, setSure] = useState(false);
    const remove = useDeleteCategory(store.uuid, category.uuid);
    const { submit, error, blocked } = useSubmit();
    const count = category.products.length;
    return (
        <div className="grid gap-3 border-t pt-4 text-sm">
            <FormError error={error} />
            {count > 0
                ? <p>Only an empty category can be deleted. Move its {count} {count === 1 ? "product" : "products"} to another one first, hidden ones too, or hide the category.</p>
                : sure
                    ? <><p>This can't be undone.</p><Button disabled={blocked} onClick={() => void submit(() => remove.mutateAsync())}>Yes, delete {category.name}</Button></>
                    : <Button variant="outline" onClick={() => setSure(true)}>Delete this category…</Button>}
        </div>
    );
}
