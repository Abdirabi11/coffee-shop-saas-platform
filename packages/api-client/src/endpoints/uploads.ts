import { z } from "zod";
import { type ApiClient, defineEndpoint } from "../http/client.ts";
import { ApiError, NetworkError } from "../http/errors.ts";
import { inside } from "../schemas/common.ts";

// As the server checks
export const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const contentType = z.enum(IMAGE_TYPES);
export const uploads = {
    // 503 UPLOADS_NOT_CONFIGURED when the server has no image storage
    signature: defineEndpoint({
        method: "POST", path: "/api/admin/menu/uploads/signature", scope: "tenant",
        body: z.object({ storeUuid: z.uuid(), kind: z.enum(["product", "category"]), contentType, bytes: z.int().min(1).max(MAX_IMAGE_BYTES) }),
        response: inside("data", z.object({
            cloudName: z.string(), apiKey: z.string(), timestamp: z.int(), publicId: z.string(), signature: z.string(), restrictions: z.record(z.string(), z.string()),
        })),
    }),
};

export type ImageFile = { type: string; size: number };
export function imageProblem({ type, size }: ImageFile): "type" | "size" | null {
    if (!contentType.safeParse(type).success) return "type";
    return size > MAX_IMAGE_BYTES || size < 1 ? "size" : null;
}

// What is used of XMLHttpRequest, which fetch can't replace: it doesn't tell
// how far an upload is
type Xhr = {
    upload: { onprogress: ((event: { lengthComputable: boolean; loaded: number; total: number }) => void) | null };
    onload: (() => void) | null;
    onerror: (() => void) | null;
    onabort: (() => void) | null;
    ontimeout: (() => void) | null;
    timeout: number;
    readonly status: number;
    readonly responseText: string;
    open(method: string, url: string): void;
    send(body: unknown): void;
    abort(): void;
};
type Browser = { XMLHttpRequest: new () => Xhr; FormData: new () => { append(name: string, value: unknown): void } };
const TIMEOUT_MS = 180_000;
const uploaded = z.object({ secure_url: z.url() });

export type Upload = { storeUuid: string; kind: "product" | "category"; file: ImageFile; onProgress: (percent: number) => void; signal: AbortSignal };

// From the browser straight to Cloudinary, as the server allowed it. Gives the
// URL to save; until it is saved somewhere, nothing shows the image.
export async function uploadImage(client: ApiClient, { storeUuid, kind, file, onProgress, signal }: Upload): Promise<string> {
    const allowed = await client.request(uploads.signature, { body: { storeUuid, kind, contentType: contentType.parse(file.type), bytes: file.size }, signal });
    const { XMLHttpRequest, FormData } = globalThis as unknown as Browser;
    const form = new FormData();
    const fields = { api_key: allowed.apiKey, timestamp: String(allowed.timestamp), public_id: allowed.publicId, signature: allowed.signature, ...allowed.restrictions };
    for (const [name, value] of Object.entries(fields)) form.append(name, value);
    form.append("file", file);

    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        const stop = () => xhr.abort();
        const fail = (error: Error) => { signal.removeEventListener("abort", stop); reject(error); };
        xhr.upload.onprogress = ({ lengthComputable, loaded, total }) => { if (lengthComputable) onProgress(Math.round((loaded / total) * 100)); };
        xhr.onerror = () => fail(new NetworkError("unknown", "No connection to the image storage"));
        xhr.ontimeout = () => fail(new NetworkError("unknown", "The upload took too long"));
        xhr.onabort = () => fail(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        xhr.onload = () => {
            let answer: unknown;
            try { answer = JSON.parse(xhr.responseText); } catch { answer = undefined; }
            const image = uploaded.safeParse(answer);
            // 400 is about the image; anything else about the storage or its keys
            if (xhr.status !== 200 || !image.success) return fail(new ApiError({ status: xhr.status, code: xhr.status === 400 ? "IMAGE_REFUSED" : "IMAGE_STORAGE_FAILED", message: `The image storage answered ${xhr.status}` }));
            signal.removeEventListener("abort", stop);
            resolve(image.data.secure_url);
        };
        xhr.open("POST", `https://api.cloudinary.com/v1_1/${encodeURIComponent(allowed.cloudName)}/image/upload`);
        xhr.timeout = TIMEOUT_MS;
        if (signal.aborted) return fail(Object.assign(new Error("Aborted"), { name: "AbortError" }));
        signal.addEventListener("abort", stop);
        xhr.send(form);
    });
}
