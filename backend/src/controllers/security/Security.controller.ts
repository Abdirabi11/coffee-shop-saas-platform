import type { Request, Response } from "express";
import { DeviceTrustService } from "../../services/security/DeviceTrust.service.ts";


export class DeviceTrustController {
  // GET /api/v1/security/devices
  static async listDevices(req: Request, res: Response) {
    try {
      const devices = await DeviceTrustService.listTrustedDevices(req.user!.userUuid);
 
      return res.status(200).json({
        success: true,
        data: devices.map((d) => ({
          uuid: d.uuid,
          deviceName: d.deviceName,
          deviceType: d.deviceType,
          deviceOS: d.deviceOS,
          deviceBrowser: d.deviceBrowser,
          trusted: d.trusted,
          lastSeenAt: d.lastSeenAt,
          loginCount: d.loginCount,
          createdAt: d.createdAt,
        })),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: "FETCH_FAILED" });
    }
  }
 
  // POST /api/v1/security/devices/:uuid/revoke
  static async revokeDevice(req: Request, res: Response) {
    try {
      const { userUuid } = req.user!;
      const result = await DeviceTrustService.revokeDeviceTrust({
        userUuid,
        deviceUuid: req.params.uuid,
        revokedBy: userUuid,
      });
 
      return res.status(200).json({
        success: true,
        message: result.sessionsMatched
          ? "Device revoked and signed out"
          : "Device revoked. It sent no identifier, so its sessions could not be matched: end them from the session list.",
        data: result,
      });
    } catch (error: any) {
      if (error.message === "DEVICE_NOT_FOUND") {
        return res.status(404).json({ success: false, error: "DEVICE_NOT_FOUND" });
      }
      return res.status(500).json({ success: false, error: "REVOKE_FAILED" });
    }
  }
 
  // GET /api/v1/security/devices/status
  static async getDeviceStatus(req: Request, res: Response) {
    try {
      const fingerprint =
        (req.headers["x-fingerprint"] as string) ||
        (req.headers["x-device-fingerprint"] as string);
 
      if (!fingerprint) {
        return res.status(200).json({
          success: true,
          data: { trusted: false, reason: "No fingerprint provided" },
        });
      }
 
      const status = await DeviceTrustService.getDeviceTrustStatus({
        userUuid: req.user!.userUuid,
        deviceFingerprint: fingerprint,
      });
 
      return res.status(200).json({ success: true, data: status });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: "FETCH_FAILED" });
    }
  }
}
