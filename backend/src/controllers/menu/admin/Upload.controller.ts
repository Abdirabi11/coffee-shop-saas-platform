import type { NextFunction, Request, Response } from "express";
import { findStoreInTenant } from "../../../middlewares/auth.middleware.ts";
import { ImageUploadService } from "../../../services/media/ImageUpload.service.ts";
import { AppError } from "../../../utils/AppError.ts";

function tenantOf(req: Request) {
    // Super admins may arrive without one
    if (!req.tenant) throw new AppError(400, "TENANT_CONTEXT_REQUIRED", "Send x-tenant-uuid to name the tenant");
    return req.tenant.uuid;
}

export class UploadController {

    // POST /api/admin/menu/uploads/signature
    // Body: uploadSignatureSchema. The browser then posts the file to
    // https://api.cloudinary.com/v1_1/<cloudName>/image/upload with api_key,
    // timestamp, public_id, signature and every field of restrictions.
    static async createSignature(req: Request, res: Response) {
        const tenantUuid = tenantOf(req);
        const { storeUuid, kind, contentType } = req.body;
        // checkPermission verified it, except for super admins
        const store = req.store ?? (await findStoreInTenant(req, storeUuid));
        if (!store) throw new AppError(404, "STORE_NOT_FOUND", "Store not found");

        const data = ImageUploadService.createSignature({ tenantUuid, storeUuid: store.uuid, kind, contentType });
        return res.status(200).json({ success: true, data });
    }

    // For routes that write an imageUrl: null, or an image of this tenant.
    // URLs stored before this rule stay as they are until changed.
    static requireOwnImage(req: Request, _res: Response, next: NextFunction) {
        const { imageUrl } = req.body;
        if (imageUrl != null && !ImageUploadService.isTenantImage(tenantOf(req), imageUrl)) {
            throw new AppError(400, "VALIDATION_ERROR", "Invalid request data", [
                { field: "imageUrl", message: "must be an image uploaded through /uploads/signature, or null" },
            ]);
        }
        next();
    }
}
