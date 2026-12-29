import type { Request } from "express";
import prisma from "../../config/prisma.ts"
import { logWithContext } from "../../infrastructure/observability/Logger.ts";
import { MetricsService } from "../../infrastructure/observability/MetricsService.ts";

// Stored when a client sends no device headers; it identifies nothing
const UNKNOWN = "unknown";
const isKnown = (value?: string | null): value is string => !!value && value !== UNKNOWN;

// Prisma ignores an undefined filter, so a missing identity would match
// every user's rows
function assertIdentity(value: string) {
  if (!value) throw new Error("IDENTITY_REQUIRED");
}

//Check if device is trusted
export class DeviceTrustService {

  static async isTrustedDevice(
    userUuid: string,
    deviceFingerprint?: string
  ): Promise<boolean> {

    if (!deviceFingerprint) return false;

    try {
      const trustedDevice = await prisma.trustedDevice.findFirst({
        where: {
          userUuid,
          deviceFingerprint,
          trusted: true,
          isActive: true,
          lastSeenAt: {
            gte: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000), // 90 days
          },
        },
      });

      return !!trustedDevice;

    } catch (error: any) {
      logWithContext("error", "[DeviceTrust] Failed to check device trust", {
        error: error.message,
        userUuid,
      });

      return false;
    }
  }

  //Trust a device. Nothing to remember without a fingerprint: every client
  //that sends none would share one row
  static async trustDevice(input: {
    userUuid: string;
    deviceFingerprint?: string;
    deviceId: string;
    ipAddress: string;
    req: Request;
  }) {
    const { deviceFingerprint } = input;
    if (!isKnown(deviceFingerprint)) return null;

    try {
      // Extract device info
      const userAgent = input.req.headers["user-agent"] || "";
      const deviceType = this.extractDeviceType(userAgent);
      const deviceOS = this.extractOS(userAgent);
      const deviceBrowser = this.extractBrowser(userAgent);
      const deviceName = input.req.headers["x-device-name"] as string;

      // Check if device already exists
      const existing = await prisma.trustedDevice.findUnique({
        where: {
          userUuid_deviceFingerprint: {
            userUuid: input.userUuid,
            deviceFingerprint,
          },
        },
      });

      if (existing) {
        // Update last seen
        await prisma.trustedDevice.update({
          where: { uuid: existing.uuid },
          data: {
            lastSeenAt: new Date(),
            loginCount: { increment: 1 },
            trusted: true,
            trustedAt: existing.trusted ? existing.trustedAt : new Date(),
            // Signed in again after a revoke: list it again, so it can be
            // revoked again
            isActive: true,
          },
        });

        return existing;
      }

      // Create new trusted device
      const device = await prisma.trustedDevice.create({
        data: {
          userUuid: input.userUuid,
          deviceFingerprint,
          deviceId: input.deviceId,
          deviceName,
          deviceType,
          deviceOS,
          deviceBrowser,
          ipAddress: input.ipAddress,
          trusted: true,
          trustedAt: new Date(),
          loginCount: 1,
        },
      });

      logWithContext("info", "[DeviceTrust] Device trusted", {
        userUuid: input.userUuid,
        deviceUuid: device.uuid,
      });

      MetricsService.increment("device.trusted", 1);

      return device;

    } catch (error: any) {
      logWithContext("error", "[DeviceTrust] Failed to trust device", {
        error: error.message,
        userUuid: input.userUuid,
      });

      throw error;
    }
  }

  // Marks the device revoked and ends its sessions and refresh tokens. Access
  // tokens carry no device, so one already issued works until it expires (15m).
  //
  // sessionsMatched is false for a device stored without any identifier
  // ("unknown" for both): its sessions can't be told from other devices', so
  // only the device row is revoked.
  static async revokeDeviceTrust(input: {
    userUuid: string;
    deviceUuid: string;
    revokedBy: string;
  }): Promise<{ sessionsMatched: boolean; sessionsRevoked: number }> {
    assertIdentity(input.userUuid);
    assertIdentity(input.deviceUuid);

    const result = await prisma.$transaction(async (tx) => {
      const device = await tx.trustedDevice.findFirst({
        where: { uuid: input.deviceUuid, userUuid: input.userUuid },
        select: { uuid: true, deviceFingerprint: true, deviceId: true },
      });
      if (!device) throw new Error("DEVICE_NOT_FOUND");

      const now = new Date();
      await tx.trustedDevice.update({
        where: { uuid: device.uuid },
        data: { trusted: false, trustRevokedAt: now, trustRevokedBy: input.revokedBy, isActive: false },
      });

      // Match on whichever identifiers the device really has
      const sameDevice = {
        ...(isKnown(device.deviceFingerprint) && { deviceFingerprint: device.deviceFingerprint }),
        ...(isKnown(device.deviceId) && { deviceId: device.deviceId }),
      };
      if (Object.keys(sameDevice).length === 0) return { sessionsMatched: false, sessionsRevoked: 0 };

      const active = { userUuid: input.userUuid, status: "ACTIVE" as const };
      const sessions = await tx.session.findMany({
        where: { ...active, ...sameDevice },
        select: { uuid: true, refreshTokenUuid: true },
      });
      const tokens = await tx.refreshToken.findMany({
        where: { ...active, ...sameDevice },
        select: { uuid: true },
      });

      // A session and its refresh token can record different identifiers (a
      // rotation without device headers), so follow the link both ways
      const tokenUuids = [...new Set([...tokens.map((t) => t.uuid), ...sessions.map((s) => s.refreshTokenUuid)])];
      await tx.refreshToken.updateMany({
        where: { ...active, uuid: { in: tokenUuids } },
        data: {
          status: "REVOKED",
          revoked: true,
          revokedAt: now,
          revokedBy: input.revokedBy,
          revokedReason: "SESSION_REVOKED",
        },
      });
      const { count: sessionsRevoked } = await tx.session.updateMany({
        where: { ...active, refreshTokenUuid: { in: tokenUuids } },
        data: {
          status: "REVOKED",
          revoked: true,
          revokedAt: now,
          revokedBy: input.revokedBy,
          revokedReason: "Device trust revoked",
        },
      });

      return { sessionsMatched: true, sessionsRevoked };
    });

    logWithContext("info", "[DeviceTrust] Device trust revoked", {
      userUuid: input.userUuid,
      deviceUuid: input.deviceUuid,
      ...result,
    });
    MetricsService.increment("device.trust_revoked", 1);

    return result;
  }

  //List user's trusted devices
  static async listTrustedDevices(userUuid: string) {
    assertIdentity(userUuid);

    return prisma.trustedDevice.findMany({
      where: {
        userUuid,
        isActive: true,
      },
      orderBy: { lastSeenAt: "desc" },
    });
  }

  //Get device trust status
  static async getDeviceTrustStatus(input: {
    userUuid: string;
    deviceFingerprint: string;
  }) {
    assertIdentity(input.userUuid);

    const device = await prisma.trustedDevice.findUnique({
      where: {
        userUuid_deviceFingerprint: {
          userUuid: input.userUuid,
          deviceFingerprint: input.deviceFingerprint,
        },
      },
    });

    if (!device) {
      return {
        trusted: false,
        firstSeen: false,
      };
    }

    return {
      trusted: device.trusted && device.isActive,
      firstSeen: true,
      lastSeen: device.lastSeenAt,
      loginCount: device.loginCount,
    };
  }

  //Extract device type from user agent
  private static extractDeviceType(userAgent: string): string {
    if (/mobile/i.test(userAgent)) return "MOBILE";
    if (/tablet/i.test(userAgent)) return "TABLET";
    if (/desktop|windows|mac/i.test(userAgent)) return "DESKTOP";
    return "UNKNOWN";
  }

  //Extract OS from user agent
  private static extractOS(userAgent: string): string {
    if (/windows/i.test(userAgent)) return "Windows";
    if (/mac os/i.test(userAgent)) return "macOS";
    if (/android/i.test(userAgent)) return "Android";
    if (/ios|iphone|ipad/i.test(userAgent)) return "iOS";
    if (/linux/i.test(userAgent)) return "Linux";
    return "Unknown";
  }


  //Extract browser from user agent
  private static extractBrowser(userAgent: string): string {
    if (/chrome/i.test(userAgent)) return "Chrome";
    if (/firefox/i.test(userAgent)) return "Firefox";
    if (/safari/i.test(userAgent)) return "Safari";
    if (/edge/i.test(userAgent)) return "Edge";
    return "Unknown";
  }

  //Clean up old untrusted devices
  static async cleanupOldDevices() {
    const cutoff = new Date(Date.now() - 180 * 24 * 60 * 60 * 1000); // 180 days

    const result = await prisma.trustedDevice.deleteMany({
      where: {
        lastSeenAt: { lt: cutoff },
        trusted: false,
      },
    });

    logWithContext("info", "[DeviceTrust] Cleaned up old devices", {
      count: result.count,
    });

    return result.count;
  }
}