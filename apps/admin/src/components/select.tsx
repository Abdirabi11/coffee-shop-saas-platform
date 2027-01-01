import { type ComponentProps, useId } from "react";
import { Label } from "@/components/ui/label";

export function Select({ label, options, ...select }: ComponentProps<"select"> & { label: string; options: ReadonlyArray<readonly [value: string, name: string]> }) {
    const id = useId();
    return (
        <div className="grid gap-1.5">
            <Label htmlFor={id}>{label}</Label>
            <select id={id} className="h-10 rounded-md border border-input bg-background px-3 text-sm" {...select}>
                {options.map(([value, name]) => <option key={value} value={value}>{name}</option>)}
            </select>
        </div>
    );
}
