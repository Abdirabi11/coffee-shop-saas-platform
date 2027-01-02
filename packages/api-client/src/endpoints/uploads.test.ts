import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ApiClient } from "../http/client.ts";
import { ApiError, NetworkError } from "../http/errors.ts";
import { imageProblem, MAX_IMAGE_BYTES, uploadImage } from "./uploads.ts";

const URL = "https://res.cloudinary.com/demo/image/upload/v1/t/a/s/b/product/c.png";
const allowed = { cloudName: "demo", apiKey: "k", timestamp: 7, publicId: "t/a/s/b/product/c", signature: "sig", restrictions: { allowed_formats: "png", overwrite: "false" } };
const request = vi.fn(async () => allowed);
const file = { type: "image/png", size: 10 };
const upload = (signal = new AbortController().signal, onProgress: (percent: number) => void = () => {}) =>
    uploadImage({ request } as unknown as ApiClient, { storeUuid: "s", kind: "product", file, onProgress, signal });

class Form { fields: Record<string, unknown> = {}; append(name: string, value: unknown) { this.fields[name] = value; } }
class Xhr {
    static last: Xhr;
    upload: { onprogress?: (event: object) => void } = {};
    onload = () => {}; onerror = () => {}; onabort = () => {};
    status = 0; responseText = ""; to: string[] = []; body?: Form;
    constructor() { Xhr.last = this; }
    open(...to: string[]) { this.to = to; }
    send(body: Form) { this.body = body; }
    abort() { this.onabort(); }
    answer(status: number, text: string) { this.status = status; this.responseText = text; this.onload(); }
}
const sent = () => vi.waitFor(() => { if (!Xhr.last?.body) throw new Error("not sent"); return Xhr.last; });
beforeEach(() => { vi.stubGlobal("XMLHttpRequest", Xhr); vi.stubGlobal("FormData", Form); Xhr.last = undefined as unknown as Xhr; });
afterEach(() => vi.unstubAllGlobals());

it("only takes what the server would", () => {
    expect([file, { type: "image/gif", size: 1 }, { type: "", size: 1 }, { type: "image/webp", size: MAX_IMAGE_BYTES + 1 }, { type: "image/jpeg", size: 0 }].map(imageProblem)).toEqual([null, "type", "type", "size", "size"]);
});

it("sends the file and every signed field to Cloudinary, and gives the URL", async () => {
    const seen: number[] = [];
    const url = upload(undefined, (percent) => seen.push(percent));
    const xhr = await sent();
    expect(request).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ body: { storeUuid: "s", kind: "product", contentType: "image/png", bytes: 10 } }));
    expect(xhr.to).toEqual(["POST", "https://api.cloudinary.com/v1_1/demo/image/upload"]);
    expect(xhr.body!.fields).toEqual({ api_key: "k", timestamp: "7", public_id: allowed.publicId, signature: "sig", allowed_formats: "png", overwrite: "false", file });
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 1, total: 3 });
    xhr.answer(200, JSON.stringify({ secure_url: URL }));
    expect([await url, seen]).toEqual([URL, [33]]);
});

it("says what went wrong: refused, no connection, or stopped", async () => {
    for (const [status, text, code] of [[400, '{"error":{"message":"bad"}}', "IMAGE_REFUSED"], [403, '{"error":{"message":"missing permissions"}}', "IMAGE_STORAGE_FAILED"], [200, "<html>", "IMAGE_STORAGE_FAILED"]] as const) {
        Xhr.last = undefined as unknown as Xhr;
        const refused = expect(upload()).rejects.toMatchObject({ constructor: ApiError, code });
        (await sent()).answer(status, text);
        await refused;
    }
    Xhr.last = undefined as unknown as Xhr;
    const cut = expect(upload()).rejects.toBeInstanceOf(NetworkError);
    (await sent()).onerror();
    await cut;
    Xhr.last = undefined as unknown as Xhr;
    const controller = new AbortController();
    const stopped = expect(upload(controller.signal)).rejects.toMatchObject({ name: "AbortError" });
    await sent();
    controller.abort();
    await stopped;
});
