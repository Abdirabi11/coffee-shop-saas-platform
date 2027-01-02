import { useEffect, useState } from "react";
import { estimateOrder, formatMoney, parseMoneyInput, type schemas } from "@coffee-shop/api-client";
import { useCreateProduct, useUpdateProduct } from "@coffee-shop/api-client/react";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm, useWatch } from "react-hook-form";
import { useBlocker } from "react-router";
import { z } from "zod";
import { useReadOnly } from "@/app/session";
import { Dialog } from "@/components/dialog";
import { Field } from "@/components/field";
import { FormError } from "@/components/form-error";
import { Select } from "@/components/select";
import { Button } from "@/components/ui/button";
import { useSubmit } from "@/lib/use-submit";
import type { MenuProps } from "./menu-page";
import { ImageField } from "./image-field";
import { asInput } from "./status";

type Props = MenuProps & { category: schemas.CategoryListItem; product?: schemas.ProductListItem };

// Edits a product, or adds one without `product`
export function ProductDialog(props: Props) {
    const readOnly = useReadOnly();
    const [open, setOpen] = useState(false);
    const [dirty, setDirty] = useState(false);
    const [asking, setAsking] = useState(false);
    // The browser's back button, and closing or reloading the tab
    const blocker = useBlocker(dirty);
    useEffect(() => {
        if (!dirty) return;
        const hold = (event: BeforeUnloadEvent) => event.preventDefault();
        window.addEventListener("beforeunload", hold);
        return () => window.removeEventListener("beforeunload", hold);
    }, [dirty]);

    const close = () => { setDirty(false); setAsking(false); setOpen(false); };
    const change = (next: boolean) => { if (next || !dirty) setOpen(next); else setAsking(true); };
    const { product } = props;
    if (readOnly && product) return <span>{product.name}</span>;
    return (
        <Dialog drawer trigger={product?.name ?? "Add a product…"} triggerClass={product && "h-auto px-2 py-1"} title={product?.name ?? "Add a product"} open={open} locked={dirty} onOpenChange={change}>
            {(asking || blocker.state === "blocked") && (
                <div role="alert" className="grid gap-3 rounded-md border border-destructive p-3 text-sm">
                    <p>What you changed isn't saved.</p>
                    <Button variant="outline" autoFocus onClick={() => { setAsking(false); blocker.reset?.(); }}>Keep editing</Button>
                    <Button variant="outline" onClick={() => { close(); blocker.proceed?.(); }}>Leave without saving</Button>
                </div>
            )}
            <ProductForm {...props} onDirty={setDirty} onSaved={close} />
        </Dialog>
    );
}

const wholeOrEmpty = z.string().trim().regex(/^\d{0,6}$/, "Enter a whole number, or leave it empty");
const form = z.object({
    name: z.string().trim().min(1, "Enter a name").max(100),
    description: z.string().trim().max(1000),
    price: z.string().refine((text) => parseMoneyInput(text) !== null, "Enter a price, like 4.50"),
    categoryUuid: z.string(),
    imageUrl: z.string().nullable(),
    sku: z.string().trim().max(50),
    tags: z.string(),
    preparationTime: wholeOrEmpty,
    calories: wholeOrEmpty,
    isActive: z.boolean(),
    isAvailable: z.boolean(),
    isFeatured: z.boolean(),
});
type Form = z.output<typeof form>;

const toForm = (product: schemas.ProductListItem | undefined, categoryUuid: string): Form => ({
    name: product?.name ?? "", description: product?.description ?? "", price: product ? asInput(product.basePrice) : "", categoryUuid, imageUrl: product?.imageUrl ?? null, sku: product?.sku ?? "",
    tags: product?.tags.join(", ") ?? "", preparationTime: String(product?.preparationTime ?? ""), calories: String(product?.calories ?? ""),
    isActive: product?.isActive ?? true, isAvailable: product?.isAvailable ?? true, isFeatured: product?.isFeatured ?? false,
});
const whole = (text: string) => (text ? Number(text) : null);
const toBody = ({ price, tags, ...form }: Form) => ({
    ...form, basePrice: parseMoneyInput(price) ?? 0, description: form.description || null, sku: form.sku || null,
    tags: [...new Set(tags.split(",").map((tag) => tag.trim()).filter(Boolean))], preparationTime: whole(form.preparationTime), calories: whole(form.calories),
});

const SWITCHES = { isActive: "Show on the menu", isAvailable: "On sale (off: sold out)", isFeatured: "Featured" };

function ProductForm({ store, details, categories, category, product, onDirty, onSaved }: Props & { onDirty: (dirty: boolean) => void; onSaved: () => void }) {
    const create = useCreateProduct(store.uuid);
    const update = useUpdateProduct(store.uuid);
    const { submit, error, secondsLeft, blocked } = useSubmit();
    // What the changes are measured against, also when newer data comes in
    const [base, setBase] = useState({ values: toForm(product, category.uuid), updatedAt: product?.updatedAt });
    const { register, control, handleSubmit, reset, setValue, formState: { errors, isDirty } } = useForm({ resolver: zodResolver(form), defaultValues: base.values });
    useEffect(() => onDirty(isDirty), [isDirty, onDirty]);

    const [uploading, setUploading] = useState(false);
    const [price, imageUrl] = useWatch({ control, name: ["price", "imageUrl"] });
    const typed = parseMoneyInput(price);
    const withTax = typed !== null && details.taxRate > 0 && estimateOrder([{ basePrice: typed, quantity: 1 }], { taxRate: details.taxRate, serviceChargeRate: 0 }).totalAmount;

    const startAgain = () => {
        const values = toForm(product, category.uuid);
        setBase({ values, updatedAt: product?.updatedAt });
        reset(values);
    };
    const save = handleSubmit((values) => submit(async () => {
        const body = toBody(values);
        if (product) {
            // Only what was changed here, so that someone else's change to
            // the rest isn't undone
            const before: Record<string, unknown> = toBody(base.values);
            const changed = Object.fromEntries(Object.entries(body).filter(([field, value]) => JSON.stringify(value) !== JSON.stringify(before[field])));
            if (Object.keys(changed).length > 0) await update.mutateAsync({ productUuid: product.uuid, ...changed });
        } else {
            await create.mutateAsync(body);
        }
        onSaved();
    }));
    return (
        <form noValidate onSubmit={save} className="grid gap-4">
            {product && product.updatedAt !== base.updatedAt && !blocked && (
                <div role="status" className="grid gap-2 rounded-md border p-3 text-sm">
                    <p>Updated elsewhere while you had it open. Saving changes only what you changed here.</p>
                    <Button variant="outline" onClick={startAgain}>Start again from the latest</Button>
                </div>
            )}
            <FormError error={error} secondsLeft={secondsLeft} />
            <Field label="Name" autoComplete="off" error={errors.name?.message} {...register("name")} />
            <Field label="Description" autoComplete="off" error={errors.description?.message} {...register("description")} />
            <Field label={`Price (${details.currency})`} inputMode="decimal" autoComplete="off" error={errors.price?.message} hint={withTax ? `About ${formatMoney(withTax, details.currency)} with ${details.taxRate}% tax` : "Before tax"} {...register("price")} />
            <Select label="Category" options={categories.map(({ uuid, name }) => [uuid, name] as const)} {...register("categoryUuid")} />
            <ImageField storeUuid={store.uuid} kind="product" url={imageUrl} onBusy={setUploading} onChange={(url) => setValue("imageUrl", url, { shouldDirty: true })} />
            <Field label="SKU" autoComplete="off" hint="Your own code for it. Optional" error={errors.sku?.message} {...register("sku")} />
            <Field label="Tags" autoComplete="off" hint="Separated by commas, like vegan, iced" {...register("tags")} />
            <div className="grid grid-cols-2 gap-3">
                <Field label="Minutes to prepare" inputMode="numeric" autoComplete="off" error={errors.preparationTime?.message} {...register("preparationTime")} />
                <Field label="Calories" inputMode="numeric" autoComplete="off" error={errors.calories?.message} {...register("calories")} />
            </div>
            {(["isActive", "isAvailable", "isFeatured"] as const).filter((field) => product || field !== "isAvailable").map((field) => (
                <label key={field} className="flex items-center gap-2 text-sm"><input type="checkbox" {...register(field)} /> {SWITCHES[field]}</label>
            ))}
            {product && <p className="text-sm text-muted-foreground">To take it off the menu for good, hide it: past orders still need it.</p>}
            <Button type="submit" disabled={blocked || uploading || (!!product && !isDirty)}>{product ? "Save" : "Add product"}</Button>
        </form>
    );
}
