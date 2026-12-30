import crypto from "node:crypto";
import { v2 as cloudinary } from "cloudinary";
import { env } from "../../config/env.ts";
import { AppError } from "../../utils/AppError.ts";

export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

// Accepted content types and Cloudinary's name for each format
export const IMAGE_FORMATS = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" } as const;
export type ImageContentType = keyof typeof IMAGE_FORMATS;
export type ImageKind = "product" | "category";

const UUID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";

// Menu images go straight from the browser to Cloudinary. The server only
// signs where one may go and what it may be; it never sees the file.
export class ImageUploadService {

    static createSignature(input: { tenantUuid: string; storeUuid: string; kind: ImageKind; contentType: ImageContentType }) {
        const { CLOUDINARY_CLOUD_NAME: cloudName, CLOUDINARY_API_KEY: apiKey, CLOUDINARY_API_SECRET: secret } = env;
        if (!cloudName || !apiKey || !secret) {
            throw new AppError(503, "UPLOADS_NOT_CONFIGURED", "Image uploads are not set up on this server");
        }

        const timestamp = Math.floor(Date.now() / 1000);
        const publicId = `t/${input.tenantUuid}/s/${input.storeUuid}/${input.kind}/${crypto.randomUUID()}`;
        // Signed, so the browser must send these as they are. No size limit
        // among them: the upload API has no parameter for one.
        const restrictions = {
            allowed_formats: IMAGE_FORMATS[input.contentType],
            // Applied before storing: the original is never kept at full size
            transformation: "c_limit,h_1600,w_1600",
            // A signature stays valid for an hour; it can't replace the image
            overwrite: "false",
        };
        const signature = cloudinary.utils.api_sign_request({ public_id: publicId, timestamp, ...restrictions }, secret);

        return { cloudName, apiKey, timestamp, publicId, signature, restrictions, maxBytes: MAX_IMAGE_BYTES };
    }

    // Whether the URL is an image this tenant uploaded: as Cloudinary returns
    // it, with nothing added. Extra path segments are refused because a
    // transformation there can pull in any other image.
    static isTenantImage(tenantUuid: string, url: string): boolean {
        const cloudName = env.CLOUDINARY_CLOUD_NAME;
        if (!cloudName || !tenantUuid) return false;
        return new RegExp(
            `^https://res\\.cloudinary\\.com/${cloudName}/image/upload/(?:v\\d+/)?t/${tenantUuid}/s/${UUID}/(?:product|category)/${UUID}\\.(?:jpg|png|webp)$`
        ).test(url);
    }
}
