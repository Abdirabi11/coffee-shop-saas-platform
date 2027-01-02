import { useEffect, useId, useRef, useState } from "react";
import { endpoints } from "@coffee-shop/api-client";
import { useUploadImage } from "@coffee-shop/api-client/react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

const PROBLEMS = { type: "Choose a JPEG, PNG or WebP image", size: "Choose an image of at most 5 MB" };

// Uploads what is chosen and hands over its URL; the form around it saves that
export function ImageField({ storeUuid, kind, url, onChange, onBusy }: { storeUuid: string; kind: "product" | "category"; url: string | null; onChange: (url: string | null) => void; onBusy: (busy: boolean) => void }) {
    const id = useId();
    const { off, upload } = useUploadImage();
    const [percent, setPercent] = useState<number>();
    const [problem, setProblem] = useState<string>();
    const [error, setError] = useState<unknown>();
    const running = useRef<AbortController>(null);
    useEffect(() => () => running.current?.abort(), []);

    const choose = async (file: File | undefined) => {
        if (!file) return;
        const wrong = endpoints.imageProblem(file);
        setProblem(wrong ? PROBLEMS[wrong] : undefined);
        setError(undefined);
        if (wrong) return;
        const { signal } = (running.current = new AbortController());
        setPercent(0);
        onBusy(true);
        try {
            onChange(await upload({ storeUuid, kind, file, onProgress: setPercent, signal }));
        } catch (failure) {
            if (!signal.aborted) setError(failure);
        } finally {
            setPercent(undefined);
            onBusy(false);
        }
    };
    return (
        <div className="grid justify-items-start gap-2 text-sm">
            <Label htmlFor={off ? undefined : id}>Image</Label>
            {url && <img src={url} alt="" className="max-h-40 rounded-md border" />}
            {off ? <p className="text-muted-foreground">Images can't be added yet: this server has no image storage.</p> : (
                <>
                    <FormError error={error} />
                    <input id={id} type="file" accept={endpoints.IMAGE_TYPES.join()} disabled={percent !== undefined} aria-invalid={!!problem} aria-describedby={`${id}-note`} onChange={(event) => { void choose(event.target.files?.[0]); event.target.value = ""; }} />
                    <p id={`${id}-note`} className={problem ? "text-destructive" : "text-muted-foreground"}>{problem ?? "JPEG, PNG or WebP, up to 5 MB"}</p>
                    {percent !== undefined && <div className="flex items-center gap-3"><progress aria-label="Uploading" max={100} value={percent} /> {percent}% <Button variant="link" onClick={() => running.current?.abort()}>Stop</Button></div>}
                </>
            )}
            {url && percent === undefined && <Button variant="link" onClick={() => onChange(null)}>Remove the image</Button>}
        </div>
    );
}
